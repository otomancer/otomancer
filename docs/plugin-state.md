# Plugin state

What a Plugin instance saves in the Plugin host's project, and how it comes back. The decision is in [ADR 0003](adr/0003-plugin-state-json-plus-append-only-blob.md) and [ADR 0005](adr/0005-plugin-instance-owns-state.md); the code is `Instrument::saveState` and `loadState` in `plugin/src/instrument.cpp`, reached through the CLAP state extension (the VST3 wrapper maps its own state calls onto it).

## What is saved

- Patch A and Patch B, each as the binary blob the core plays (any `schemaVersion` it accepts; an older, shorter blob is saved as it came and loaded with `llm_load_patch_sized`'s rules, the defaults filling the new fields), as its JSON (name and Provenance, kept byte for byte and never read by the native side), and the four Macro names. Copies, not references to the Library: a project opens the same on a machine with no Library. No blob means the default Patch (A) or no Patch B.
- The Morph state: engaged, and the position, which is the Morph position host parameter. A reopened project shows its Morph engaged in the window ([Plugin window](plugin-window.md#morph)).
- The Macro positions, which are the Macro host parameters, and the Output volume.
- Not saved: Latch, held notes, the pedal, the Plugin host's transport.

## Layout

Little-endian. `"OTMS"`, u32 state version (1), u32 flags (bit 0: Morph engaged), six float64 parameter values in id order, then for Patch A and for Patch B: u32 length and blob, u32 length and JSON, four u32-length Macro names. Like the Patch blob, the state is append-only: a later version adds fields at the end, and this reader ignores bytes it does not know. Bytes that do not parse (wrong magic, a version below 1, a cut, a blob the core refuses, a non-finite value) are refused and change nothing.

## Behaviour

- Loading works with the editor closed: the instance restores from the blobs. The Engine takes the loaded state at the start of the next process call (or at activation, which rebuilds the Engine and so puts the project back in); the audio thread never waits for the main thread and never allocates doing it.
- The Macro positions and Morph position are in force from the first sample after a load, without the usual 20 ms glide, and the output volume starts at its saved value.
- The Macro names shown to the Plugin host follow Patch A after a load, on hosts that can rename parameters.
- A Factory Patch chosen in the host's preset browser is a state of this layout (see [Plugin presets](plugin-presets.md)); it takes only Patch A and the Macro positions from it.
- A Patch reaches an instance through `Instrument::setPatch`: from the window (a Patch the player loads, edits or Morphs to, with the JSON the UI holds), a project's state or the host's preset browser. The window keeps no state of its own ([Plugin window](plugin-window.md)). When it opens it takes the Patch the instance holds, and does not write it back, so the JSON and Provenance saved with it stay as they were.
- A state loaded into an instance that already holds a Patch B, with none of its own, leaves that Patch B in the Engine (the core cannot forget one) but Morph is off. A reopened project is a new instance, so this only concerns a host that reloads a state in place.
