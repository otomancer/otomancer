# Application architecture — v1 (draft)

Status: decided in *Application architecture and module boundaries*. Builds on [ADR 0001](adr/0001-plain-cpp-dsp-core.md) (plain C++20 core, single-threaded WASM in a hand-written AudioWorkletProcessor, no COOP/COEP) and on [Patch schema v1](patch-schema.md).

## Packaging

- v1 is a static web app, installable as a PWA on Chromium (Chrome, Edge). The same C++ core also ships as the **Plugin** (CLAP and VST3 instrument, `plugin/`, built with clap-wrapper), whose scope and permanent identity are in [ADR 0006](adr/0006-plugin-scope-and-identity.md); it is not part of the web app, and the web app stays the way to play outside a DAW. No desktop wrapper (Electron, Tauri) in v1.
- Browser tiers as in *Web audio platform constraints*: Chromium tier 1, Firefox tier 2, Safari tier 3 (no MIDI).

## Repository layout

```
schema/   machine-readable Patch schema definition + code generator
core/     C++20 DSP core (CMake, native unit tests)
web/      one Vite + Svelte + TypeScript app, modules as folders
plugin/   the Plugin: CLAP and VST3 over core/ (CMake, clap-wrapper), its own tests
          (later: hardware/ next to core/)
```

## Patch schema as single source

- One machine-readable definition of every Patch field (id, type, range, unit, curve, default, meaning) lives in `schema/`.
- A build-time generator emits:
  - the C++ header: numeric parameter ids, ranges, curves, defaults, and the flat binary Patch layout;
  - TypeScript types for the JSON Patch;
  - the TS validate-and-clamp module;
  - the JSON Schema given to the LLM;
  - the UI metadata (labels, units, curves, grouping) for the editor.
- `docs/patch-schema.md` is generated from the definition, or checked against it in CI.

## Web modules

Each module depends only on modules listed before it.

| module | role |
|---|---|
| `schema-gen` | generated output (types, ids, binary layout, JSON Schema, UI metadata) |
| `validation` | the one validate-and-clamp path every incoming Patch takes (LLM, JSON import, share URL, factory, Capture); returns the corrected Patch and a report |
| `engine-host` | the **EngineHost** interface plus its web implementation over the AudioWorklet |
| `input` | MIDI, on-screen keyboard and PC keyboard, normalized; MIDI learn |
| `llm` | provider adapters (contract: [Generation contract v1](generation-contract.md)); calls run on the main thread with async `fetch`, and audio keeps playing during a Generation |
| `library` | Library persistence in IndexedDB, factory asset, migrations on read, export/import, share URL ([Library v1](library.md)) |
| `settings` | app settings |
| `state` | stores, undo/redo, orchestration |
| `ui` | Svelte components; talks to the engine only through EngineHost |

The UI, `state`, `llm`, `library` and `settings` never touch the AudioWorklet directly. The Plugin reuses them in a webview by providing its own EngineHost over a bridge to the instance ([Plugin window](plugin-window.md)).

## State ownership

- The app (TypeScript `state`) is the source of truth for the current Patch and for Morph state (A, B, engaged, position). The core is a renderer: it receives whole Patches and single edits, and sends back only read-only data.
- Macro positions and the Morph position set from MIDI also pass through the app, because the `input` module runs on the main thread.
- Changes made outside the app arrive through `EngineHost.onOutsideChange` (a Patch, a Macro position, the Morph position; [ADR 0005](adr/0005-plugin-instance-owns-state.md)). `state` applies them by the usual rules: Macro and Morph positions are not undoable, a Patch load is one undo step, and nothing is sent back to the Plugin host. While Morph is engaged the store is locked, so an outside Patch load is refused then (Macro and Morph positions still move). The web EngineHost reports none.

## Undo / redo

- Undo works at Patch level. The Patch is an immutable value in the store, and the undo stack holds Patch snapshots.
- One undo step per gesture: a completed knob drag, an applied Generation or Refinement, a Patch load, a Capture.
- Macro positions and the Morph position are performance controls and are never undoable. Although a Patch stores its Macro positions (`macros[n].value`), undo/redo restores a snapshot with the **live** Macro positions laid over it. The exception is undoing or redoing a Patch load, a Generation or Refinement, or a Capture: those gestures replaced the positions on purpose, so the snapshot's stored positions come back with it.
- While Morph is engaged, undo/redo is suspended. Entering Morph creates no step. A Capture creates one step. Leaving Morph creates one step, unless the user leaves at position 0 with no change. Undoing a leave restores Patch A as it was on entry and does not re-engage Morph. Morph state (A, B, position) is never on the stack.

## TS ↔ core boundary

- **Patch**: a fixed-size flat binary struct (float32 and int32 fields; fixed-capacity arrays: 16 Pattern steps, 6 chord intervals, 4 × 8 Macro targets referencing numeric parameter ids). Its layout is generated from the schema and versioned by `schemaVersion`. The plugin state and the hardware storage use the same struct. JSON remains the only interchange format (Library, export, share, LLM).
- **Core C ABI** (sketch): `init(sampleRate)`, `load_patch(slot)` reading the struct from WASM memory, `set_param(id, value)` with generated numeric ids, plus note, controller, Macro, Morph, transport and clock entry points.
- **Clamping**: the core clamps every value it receives, as a defensive measure. On hardware there is no TS validation layer in front of it.

## UI ↔ worklet protocol

- **Transport**: `AudioWorkletNode.port.postMessage`. Messages form a typed TypeScript discriminated union. Patches travel as transferable `ArrayBuffer`s holding the binary struct. No SharedArrayBuffer is required.
- **Application**: the worklet drains its message queue at the start of each `process()` call and applies everything at block boundaries (128 frames). Continuous edits are not coalesced on the UI side.
- **Inbound** (main → worklet):
  - `init`, `loadPatch(slot A|B)`, `setParam`. In the web build `init` is not a message: the compiled Module arrives through `processorOptions` and the worklet initializes the core with its own sample rate before posting `ready`;
  - `noteOn`, `noteOff`, `pitchBend`, `modWheel`, `sustain`;
  - `macroPosition(n)`;
  - `morphEngage`, `morphPosition`, `morphLeave`, `capture`;
  - `transport(play|stop)`, `latch`, `tempoOverride`;
  - `allNotesOff`.
- **Outbound** (worklet → main):
  - `ready`;
  - status at about 30 Hz, sent only when something changed. It carries the effective pre-modulation values (base + Macro offsets, and the blended values while Morph is engaged), active voices, the current Pattern step and the transport state. Macro and Morph math therefore exists only in the core. Status also carries `peak`, the largest output sample since the previous status: a diagnostic level meter that the smoke test uses to show a note is audible;
  - `captured`, carrying the binary struct;
  - errors.
- **Visualizations**: oscilloscope, spectrum and level meters come from an `AnalyserNode` on the main thread, tapping the worklet output. The core is not involved. The UI reads it through `EngineHost.output` (mono and per-channel waveform buffers and a spectrum buffer), which any other EngineHost provides too.

## Capture

The core produces the frozen Patch, as a binary struct, using the rules in [Patch schema v1, Morph](patch-schema.md#morph). The app then:
1. converts it to JSON;
2. adds provenance (the parent Patches and the Morph position);
3. passes it through `validation`;
4. makes it the current Patch, as one undo step, and leaves Morph (Capture, like Leave, ends the Morph; undoing it restores Patch A and does not re-engage Morph).

The core answers a `capture` message with `captured`: the binary struct, the side that dominated the discrete settings, and the number of Macro targets dropped per Macro. Names are not in the struct: the app names the result "<A> × <B>" and takes each Macro's name from the dominant side. Leave (when the position is not 0) uses the same freeze, without the Library entry.

## Input layer

- MIDI, the on-screen keyboard and the PC keyboard all play at the same time. Each source is normalized into common events: note on/off with velocity, pitch bend, mod wheel, sustain, CC.
- MIDI learn is applied in `input`: a CC maps to Macro slot 1–4 or to the Morph position (defaults CC 16–20), with pickup.
- Events are forwarded to EngineHost immediately, with no look-ahead scheduling. Pattern timing is sample-accurate because the Pattern runs in the core.
- MIDI sits behind the `input` interface, so a native bridge or a plugin host can replace WebMIDI.
- Default CC map, pickup, the hold rules for keys, sustain and Latch, the computer-keyboard map and every shortcut: [Input mapping v1](input.md).

## Settings

App settings live in their own versioned JSON object in `localStorage`, separate from the Library and never part of Patch export:
- MIDI learn bindings;
- tempo lock;
- chosen provider and model, and the saved OpenAI-compatible endpoints (preset, name, base URL);
- per model, whether it falls back to unconstrained JSON output after a schema rejection ([Generation contract](generation-contract.md#schema-rejection-fallback));
- preferred MIDI device;
- computer-keyboard octave offset and velocity, and whether on-screen key labels are shown ([Input mapping v1](input.md#settings-added)).

API keys are not part of this object. Key values live in their own `keys` object. That object, the OpenRouter connect flow, the disclosure text and the site's CSP are specified in [API keys and privacy v1](privacy.md).

## Engine startup

1. The main thread fetches the `.wasm` file and compiles it into a `WebAssembly.Module`. The worklet cannot fetch.
2. The compiled Module is passed to the worklet through `processorOptions`.
3. The worklet instantiates it and calls `init(sampleRate)`. The core generates its wavetables there, with the same code as on the Daisy. The worklet then posts `ready`.
4. The `AudioContext` is created and resumed on the first user gesture. Until `ready` arrives, the UI shows an engine-loading state; the Library and Prompt entry are already usable.

The core accepts any sample rate from 44.1 to 192 kHz (a Plugin host may run at 176.4 or 192 kHz; the web build stays at the AudioContext rate). The fixed delay-line, reverb and limiter buffers are sized for 192 kHz, so memory does not grow with the rate; the render checks (finite, non-silent, no clipping) and the native-vs-WASM parity run at 192 kHz as well as 48 kHz; the delay, reverb and limiter buffers are about twice as large as before, which counts against the Daisy memory budget. Boot time is a measured acceptance figure: ≤ 500 ms in the worklet, ≤ 3 s on the Daisy ([Test and evaluation strategy](testing.md#boot-time-in-the-browser)). If it is too slow, the fallback is precomputed tables shipped as an asset.

## Engine failure

- EngineHost catches WASM traps and `processorerror` and reports "engine stopped — restart" to the UI.
- Restart recreates the node, re-initializes the core and reloads the current Patch from app state. Nothing is lost, because the app owns the state. Held notes are released.
- A suspended `AudioContext` is resumed on the next user gesture.
- No silent automatic restart in v1.
