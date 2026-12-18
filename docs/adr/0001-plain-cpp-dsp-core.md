# Plain C++20 DSP core, not Faust, Rust or Cmajor

The DSP core must run in three places:
- the browser, as WASM in an AudioWorklet;
- native plugins (CLAP first, then VST3, LV2, AU);
- a Daisy Seed3-class board.

It must also hold the control logic (Macro evaluation, Pattern playback, Morph), so a future hardware build works without a host. Coding agents write most of the code. We write the core in a restricted subset of C++20:
- no heap after init, no exceptions, no RTTI;
- float32 only;
- maximum polyphony fixed at compile time.

The core is built with:
- Emscripten, single-threaded, for the web: a plain WASM module instantiated by a hand-written AudioWorkletProcessor. Emscripten's Wasm Audio Worklets API (`-sAUDIO_WORKLET`) is not used, because it needs `WASM_WORKERS` and shared memory, which would bring back COOP/COEP;
- CLAP plus clap-wrapper for plugins;
- libDaisy for embedded.

The project is MIT-licensed.

## Considered options

- **Faust**: the widest documented target coverage and polyphony built in. It was rejected as the core language because sequencing, voice allocation and Macro logic are awkward in it, and coding agents write it poorly. Faust-generated C++ blocks inside the C++ core were also rejected: a second language and build step for little gain.
- **Rust**: an excellent language with a good `no_std` and WASM story. It was rejected because the plugin framework (nih-plug) is in maintenance mode, the Daisy crates are community-maintained with uneven quality, and its VST3 bindings may carry GPLv3.
- **Cmajor**: rejected because of its GPLv3 or paid licence, a single vendor, and no documented embedded target.
- **JUCE**: rejected because of its AGPL or paid licence, no WASM target, and no native CLAP.

## Consequences

- Voice management, parameter smoothing and the UI-to-worklet parameter bridge are written by hand.
- No WASM-vs-native spike was run: the Daisy budget (~10k cycles per sample) binds harder than the browser's. Per-voice cost must be measured on the board.
