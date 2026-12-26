# Otomancer

Otomancer is a browser synthesizer you program with words. Describe a sound ("fat rubbery bass that bounces", "lunar landscape with alien squirrels"), and a language model returns a **Patch** for a real synth engine: oscillators, filter, envelopes, effects, four **Macros** and an optional arpeggio or sequence. You then play it from a MIDI controller or the computer keyboard, refine it in words ("darker"), compare **Variations**, **Morph** between two Patches, and keep the result in a local Library.

The output is an instrument, not a recording. There is no account, no subscription and no server of ours in the middle.

Status: **v1.2.0**. The web app is at https://otomancer.app (it also takes a picture, with or without a Prompt, to inspire a sound; images tried live with OpenAI), and the **Plugin** (CLAP and VST3 instrument, [install steps](#plugin)) is released: with a window on Linux, and sound only on Windows and macOS. Only the Linux Plugin has been tried by hand; the Windows and macOS builds have never been run by hand and are untested ([CHANGELOG.md](CHANGELOG.md), "Not tested"; [ADR 0006](docs/adr/0006-plugin-scope-and-identity.md)). The showcase page (demo clips, a song made with the engine, screenshots) is at https://www.otomancer.app. The specification and the docs are in `docs/`; terms are defined in `CONTEXT.md`.

## What you can do without a key

Generation needs an API key. Everything else works without one: 25 Factory Patches, manual editing, the Library, Morph, Patterns, MIDI and keyboard play. The app makes no network call of its own, but it has no service worker either: it must be loaded once with a network, and it keeps working while the tab stays open without one. Opening it fresh with no network is not supported.

## Run and build

Requirements: Node 26, pnpm 10, CMake and a C++20 compiler (native tests), network access at the first Plugin build (clap-wrapper, the CLAP headers and the VST3 SDK are downloaded by CMake) and at the first Plugin check (pluginval is fetched by the script), [clap-validator](https://github.com/free-audio/clap-validator) on the `PATH` (`cargo install --locked --git https://github.com/free-audio/clap-validator --rev 1ca4c22`, the commit CI uses), and Emscripten (`emcc`, pinned to 7.0.5 in CI) for the WebAssembly core. `scripts/build-wasm.sh` sources `~/emsdk` if `emcc` is not on `PATH`.

```sh
pnpm install
pnpm build:wasm          # DSP core to web/public/otomancer_core.wasm
pnpm --filter @otomancer/web dev    # dev server (runs the Paraglide and schema steps first)
```

The scripts in the root `package.json`:

| Script | What it does |
|---|---|
| `pnpm build` | everything CI runs, in order: schema check, typecheck, i18n check, WASM build, TS tests, native tests, the Plugin build and checks, script tests, render and parity checks, eval tests, web build, Playwright E2E, listening tests |
| `pnpm build:web` | production build of the web app |
| `pnpm build:wasm` | the DSP core as WebAssembly |
| `pnpm build:native`, `pnpm test:core` | native C++ build and its tests (`ctest`) |
| `pnpm build:plugin`, `pnpm test:plugin` | the Plugin (`build/plugin/assets/Otomancer.clap` and `Otomancer.vst3`), then its tests, the parity render against the core, clap-validator and pluginval |
| `pnpm test:ts`, `pnpm test:scripts`, `pnpm test:eval` | TypeScript, script and evaluation tests |
| `pnpm test:e2e` | Playwright smoke test (production CSP enforced) |
| `pnpm typecheck` | TypeScript and Svelte checks |
| `pnpm check:schema`, `pnpm check:i18n`, `pnpm check:renders`, `pnpm check:parity` | consistency checks |
| `pnpm render` | offline render of a Patch with the native core |
| `pnpm eval`, `pnpm eval:listen`, `pnpm eval:match` | evaluation of Generation quality (needs a provider key in the environment) |
| `pnpm factory:add`, `factory:check`, `factory:sync` | maintain the Factory Patches |
| `pnpm bench:prepare`, `bench:check`, `bench:firmware` | Daisy Seed3 benchmark tooling |

`pnpm build` and the CI workflow (`.github/workflows/`) call the same scripts, and none of them needs an API key.

Browsers: Chromium is the first tier, Firefox the second (documented limits), Safari the third (no Web MIDI, so MIDI controls are hidden).

## API keys and privacy

You bring your own key. Requests go straight from your browser to the provider you chose; the app has no backend, no analytics and no telemetry, and loads no third-party scripts, fonts or CDN resources.

- Keys are kept in `localStorage` ("Remember on this device", on by default) or in `sessionStorage` (gone when the tab closes). They never appear in an export, a Library backup, a share link or a Generation record.
- Each Generation sends the provider your Prompt or instruction (and, if you attached an image, a reduced copy of it without metadata), the system prompt with worked examples and, for a Refinement, the current Patch and your earlier Prompts. Nothing else. The provider's own data policy applies.
- A share link carries the Patch in the URL fragment, which the host never sees.
- With a local runtime (Ollama, llama.cpp, LM Studio) nothing leaves your machine through the app.
- Advice: create a dedicated key with a spending limit.

Details and the reasoning: [docs/privacy.md](docs/privacy.md) and [ADR 0002](docs/adr/0002-user-api-keys-live-in-the-browser.md).

## LLM providers

Anthropic, OpenAI, Gemini, and any OpenAI-compatible endpoint (OpenRouter, Ollama, llama.cpp, LM Studio, custom). "Connect with OpenRouter" gives a revocable key without pasting one.

Verification status, stated plainly:

- The **Anthropic and Gemini adapters are not evaluated**: the owner has run text Generation with them by hand in the Plugin window, but no evaluation run covers them, and images on them are not recorded as tried. Expect rough edges, and please report them.
- The OpenAI-compatible adapter is the one that has been tried against real services.
- Models outside the curated list are labelled "untested".

## Languages

The UI ships in seven languages: English (source), Italian, French, Spanish, German, Japanese and Simplified Chinese. The language follows your browser and can be changed in Settings.

**Machine-drafted translations.** The Italian texts were reviewed by the project owner. French, Spanish, German, Japanese and Simplified Chinese (UI and Factory Patch text) were drafted by an AI agent and have **not been reviewed by native speakers**. Mistakes are likely, and corrections are welcome (see [CONTRIBUTING.md](CONTRIBUTING.md)). See [docs/localization.md](docs/localization.md).

## Plugin

`plugin/` builds Otomancer as an instrument for a Plugin host (a DAW), in CLAP and VST3, with [clap-wrapper](https://github.com/free-audio/clap-wrapper) over the same C++ core as the web app. It takes notes, pitch bend, the mod wheel (CC 1), the sustain pedal (CC 64) and CC 16-20 (Macros, Morph position) from the track, follows the Plugin host's tempo and transport, and returns stereo audio at any block size and at sample rates from 44.1 to 192 kHz (a host at another rate gets the nearest supported one, at the wrong pitch). Its identity is permanent: vendor `Otomancer`, CLAP id `app.otomancer.otomancer`, and the VST3 class UID derived from it (ADR 0006).

What the Plugin does ([CHANGELOG.md](CHANGELOG.md) has the list and what is untested): on Linux (X11 or XWayland hosts) it has a window with the web app's UI over the instance's state ([docs/plugin-window.md](docs/plugin-window.md)): Perform and Generate modes with the parameter editor, Morph (Capture), the Library (files on disk, shared by every instance), per-machine settings with MIDI learn, and Generation (the Prompt, Variations and Refinement with your own provider key, kept in the system keychain or a private file; see [docs/privacy.md](docs/privacy.md#plugin)). On Windows (WebView2, in the host's process) the same window is in the builds after 1.2.0, not yet tried by hand: Perform, Generate with the editor and undo, and Morph; the Library works there, but a provider key is not saved yet (it works until the window closes). There is no window on macOS: the Plugin plays, but is edited only through the host's parameters. It plays the default Patch (Init) until one is chosen, offers the 25 Factory Patches in the host's preset browser ([docs/plugin-presets.md](docs/plugin-presets.md)) and saves and restores its state in the project ([docs/plugin-state.md](docs/plugin-state.md)). A Pattern runs only from notes the DAW plays, never from the transport. It has six host parameters (four Macros, Morph position, output volume; CC 16-20 move them, ids in [docs/plugin-parameters.md](docs/plugin-parameters.md)).

**What was checked.** The Linux Plugin was tried by hand in a Plugin host and works; that check was not itemised, so no host is certified (Reaper and Bitwig in particular are not individually reported). The macOS and Windows builds were **never run by hand**, and CI on the three OSs had never run before this release. Generation in the Plugin was tested only against a stand-in provider: no real provider or keyring was used. clap-validator, pluginval (with its editor tests on a virtual display), the parity render and a test that opens the real window on a virtual X display pass on Linux.

### Install

CI builds and validates the Plugin on Linux, Windows and macOS. Every CI run keeps one archive per OS as an artifact (Actions tab), and the [GitHub Release](https://github.com/otomancer/otomancer/releases) of each version carries them: the `.clap`, the `.vst3` and an `INSTALL.txt` with these steps. **Nothing is signed with an identity** (the macOS bundles are sealed ad hoc). Rescan plugins in your Plugin host after copying.

- **Linux** (`otomancer-plugin-*-linux.tar.gz`): copy `Otomancer.clap`, `otomancer-ui-helper` and `otomancer-ui-webview.so` (together: the window's process and its webview) to `~/.clap` and the `Otomancer.vst3` folder to `~/.vst3`. The window needs `libwebkit2gtk-4.1` (Debian and Ubuntu: `apt install libwebkit2gtk-4.1-0`); without it the Plugin still plays, and its window says what to install. Building it needs `libgtk-3-dev`, `libwebkit2gtk-4.1-dev`, `libx11-dev`, `libxi-dev`, `libxtst-dev` and `pkg-config`.
- **Windows** (`otomancer-plugin-*-windows.zip`, never tried by hand; its window needs the WebView2 runtime that Windows 11 and most up-to-date Windows 10 have): copy `Otomancer.clap` to `C:\Program Files\Common Files\CLAP` and the `Otomancer.vst3` folder to `C:\Program Files\Common Files\VST3`. SmartScreen may warn about the unsigned download: choose "More info", then "Run anyway" (or right-click the zip, Properties, "Unblock", before extracting).
- **macOS** (`otomancer-plugin-*-macos.tar.gz`, **experimental**; Apple Silicon, macOS 12 or later; the window was built after the first release and is not in a release yet): extract the archive, then run `xattr -dr com.apple.quarantine Otomancer.clap Otomancer.vst3` in its folder (macOS says the download is "damaged" until you do), then copy `Otomancer.clap` to `~/Library/Audio/Plug-Ins/CLAP` and `Otomancer.vst3` to `~/Library/Audio/Plug-Ins/VST3`. Both bundles are signed ad hoc (sealed as a whole, with no developer identity) but not notarized, which is why the quarantine mark has to be cleared. The window is a panel of a helper program inside each bundle; if it stays grey or does not open, send `~/Library/Logs/Otomancer/ui.log`.

To build it yourself: `pnpm build:plugin && pnpm test:plugin && pnpm package:plugin`.

## Hardware status

The DSP core is plain C++20, float32 and allocation-free after init, and runs in the web app (as WebAssembly) and in the Plugin (native). The aim is also to run it on an Electro-Smith Daisy Seed3. **No hardware build exists.** v1.0.0 was the web app only and v1.1.0 adds the Plugin (see Plugin above), and nothing in this repository claims that the core runs on the Daisy.

The acceptance figures for the Daisy (8 voices plus effects at most 70 % of the cycle budget, boot at most 3 s) have **not been measured**: no board has run the benchmark firmware yet, and `firmware/daisy-bench/` has never been built against the real libDaisy. See [firmware/daisy-bench/README.md](firmware/daisy-bench/README.md).

## Repository layout

`core/` C++ DSP core, `schema/` Patch schema and generator, `web/` the app, `content/` Factory Patches, `eval/` Generation evaluation, `scripts/` tooling, `firmware/` benchmark firmware, `docs/` design documents.

## License

Per the project specification (and [ADR 0001](docs/adr/0001-plain-cpp-dsp-core.md)):

- **Code: MIT** (see [LICENSE](LICENSE)).
- **Factory Patches, their Prompts and Explanations, the few-shot list and their translations: CC0 1.0** (see [content/LICENSE.md](content/LICENSE.md)).


## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
