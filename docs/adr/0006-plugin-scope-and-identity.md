# Plugin: scope, stages and a permanent identity

Status: proposed

Otomancer becomes a Plugin: an instrument (notes in, stereo audio out; no audio input, no notes out) in CLAP and VST3, built with clap-wrapper over the C++ core, for Linux and Windows, plus an unsigned, experimental macOS build. AU, LV2, the clap-wrapper standalone app, installers and code signing come later, when there is demand. Outside a DAW, the web app remains the way to play. The Plugin lives in this repository (`plugin/` beside `core/`) and shares one version number with the web app, so a Patch exported from web app vX opens in Plugin vX.

Its identity is permanent, because DAW projects store it: vendor **Otomancer**, CLAP id **`app.otomancer.otomancer`** (from the project's domain, otomancer.app), and the VST3 class UID that clap-wrapper derives from that id. The class UID is `6F84A5CE3989591A9AB8D25A36C934A3` (clap-wrapper v0.18.0); `plugin/tests/vst3_identity_test.cpp` pins it, so a clap-wrapper upgrade that changed the derivation fails the build. Changing any of them after the first release orphans every saved project.

## Stages

- **Spike** (done, issue #1): a minimal CLAP with a choc webview, tried in Reaper v7.86 and Bitwig under X11 and under XWayland (inside a nested weston, not a full desktop session). **Result: the webview runs in a child process, not in the host's.** In Reaper the in-process webview froze the whole DAW: Reaper already loads `libgdk-3` itself (its X11 backend), and the Plugin's GTK shared that one GDK display and event queue. The child process (its own GTK and WebKitGTK, a `GtkPlug` made for the host's window id) opens, closes and reopens, runs two instances, repaints, and gets the space bar back to the DAW in both DAWs, and `fetch` POST with SSE streaming to an LLM provider works from the page. Two things the real Plugin must do: the helper sets `GDK_BACKEND=x11`, and it follows the host window's size by itself, because Bitwig resizes its window without ever calling `set_size`. The Plugin links no GTK and ships a helper executable beside the Plugin file. The same checks pass under XWayland (windows, resize, reopening, the space bar). Wayland-only hosts have no X11 window to embed into, so they stay out of the Linux scope until a Wayland route is tried. The spike's code was deleted when Stage 1 got its own helper (`plugin/src/gui/helper.cpp`, [Plugin window](../plugin-window.md)).
- **Stage 0, headless**: CLAP and VST3 with no UI of their own. Six host parameters (four Macros, Morph position, output volume), state per [ADR 0003](0003-plugin-state-json-plus-append-only-blob.md), Factory Patches in the host's preset browser, the Plugin host's clock and transport, and sample rates up to 192 kHz.
- **Stage 1, Player**: the web UI in a choc webview, opening in Perform mode, with the Library on disk ([ADR 0004](0004-plugin-library-on-disk.md)) and the parameter editor. The instance owns the state ([ADR 0005](0005-plugin-instance-owns-state.md)). Prompt and Generation are hidden.
- **Stage 2, Generation**: Prompt, Generation and Refinement. API keys are in the OS keychain, and `fetch` goes directly from the webview, with a native proxy as the fallback.

## Windows and macOS windows

Both get the same window as Linux, with full parity. Windows comes first and is released as 1.3.0, then macOS as 1.4.0, so a mistake in the part the platforms share is found once. macOS is Apple Silicon only, macOS 12 or later (tried on Sequoia only), and stays unsigned and experimental: signing is reconsidered only if the macOS spike (#34) shows that the window or the keys do not work without it. Whether each webview runs in the host's process or in a helper process is decided by its spike (#29, #34).

**Windows, result of the spike (#29, 2026-12-24): the webview runs in the host's process.** The owner tried both models on their Windows PC in Reaper and Bitwig (WebView2 runtime 159, CLAP and VST3). A first run showed two faults of the spike's own code, not of either model (the plugin waited for the helper without answering its messages; focusing the webview re-triggered itself), and after the fixes the owner reported that everything seemed fine, without sending new logs or going through the checks one by one. With both models working, in-process wins: the reason for a child process on Linux (the host's own GTK) does not exist, WebView2 already runs web content in processes of its own, there is no second unsigned executable to ship, and no window is parented across processes. To carry into the real window: call `SetFocus` on the webview only when the focus is not already in it, and choose the WebView2 user data folder (choc's default is named after the host's executable). Not reported: what a user sees without the WebView2 runtime (#32). The spike is on the branch `spike/webview2-window`, to be deleted with #31.

## Behaviour that differs from the web app

- A Plugin host's transport gives a Pattern only its timing. It never starts one: with no notes from the DAW, a Pattern stays silent. The stored chord and drones start only from Play in Perform mode. This changes `Engine::setClock`, which today plays the Pattern on a rising transport.
- Macro moves from the UI and from MIDI CCs go through the host parameters, so the DAW records them. Automation in read mode wins. The Morph position parameter does nothing while Morph is not engaged, and automation never engages or leaves Morph.
- The computer keyboard plays no notes. Keys the UI does not use, the space bar included, go back to the DAW.
- The undo stack survives closing the window (the instance keeps it as opaque snapshots) but not closing the project. Closing the window cancels a running Generation, and it shows as interrupted when the window opens again.
- The window is resizable, with a minimum size. Its size is remembered per machine. Settings are per machine, kept apart from the web app's, and the tempo lock does not exist in the Plugin.

## Verification

`pnpm build` (Linux) builds the Plugin and runs clap-validator, pluginval and a parity render of test Patches through the Plugin against the core's golden files. CI builds and validates on the three OSs and keeps the archives. The release checklist adds a manual check in Reaper and Bitwig, including opening a project saved by the previous version.
