# Spike: choc webview inside a CLAP (issue #1)

Throwaway. It answers one question for [ADR 0006](../../docs/adr/0006-plugin-scope-and-identity.md): can the web UI run in a choc webview parented into the Plugin host's window on Linux, in the same process? It is not part of `pnpm build` and is deleted once the ADR records the result.

What it is: a silent CLAP instrument (notes in, stereo out) with a GUI. The window is a WebKitGTK view served from choc's custom scheme, in a **child process** (`otomancer-choc-spike-helper`, which must sit next to the `.clap`) that reparents its window into the host's X11 window. The plugin links no GTK.

The first version ran the webview in the host's process and froze Reaper v7.86 on X11: Reaper already loads `libgdk-3` itself, so both share one GDK display. That is why the child process exists. The page can `fetch` POST with SSE streaming to Anthropic or OpenAI.

## Build

```sh
sudo apt install cmake g++ pkg-config libgtk-3-dev libwebkit2gtk-4.1-dev
cmake -S plugin/spike -B build/spike -DCMAKE_BUILD_TYPE=Release
cmake --build build/spike
mkdir -p ~/.clap && cp build/spike/otomancer-choc-spike.clap build/spike/otomancer-choc-spike-helper ~/.clap/
```

choc and the CLAP headers are fetched by CMake at pinned commits. Reaper and Bitwig scan `~/.clap` (in Reaper: Options > Preferences > Plug-ins > CLAP; Bitwig: Settings > Locations).

The plugin id is `app.otomancer.spike-choc`. The permanent id `app.otomancer.otomancer` is not used here.

## Running it

Everything the plugin does is appended to `/tmp/otomancer-spike.log` (`tail -f` it). A page message such as `page: ["loaded","foo://..."]` means the page ran and `window.spikeReport` crossed into C++.

For XWayland, run the DAW with `GDK_BACKEND=x11` (this makes GTK use X11) and make sure it runs under XWayland, for example `env -u WAYLAND_DISPLAY` for a Qt DAW or `QT_QPA_PLATFORM=xcb`. Under a pure Wayland DAW the plugin refuses the window (`CLAP_WINDOW_API_X11` only), and that is expected.

Follow [CHECKLIST.md](CHECKLIST.md) and fill in the results.
