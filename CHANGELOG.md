# Changelog

## Unreleased — the Plugin window on macOS

Not in a release, and not tried by hand in a DAW.

- **The macOS Plugin window follows the host window's move with less delay** (#41, `docs/plugin-window.md`, Following the host's window): while the host window moves, the helper reads that window's position itself (one window, no permission), at the display's rate, and keeps the panel at the window plus the offset; the Plugin's frame stays the authority when the window stands still and for a resize. Nothing else was changed (showing, hiding, switching to another program, keys, dialogs). Measured on a macOS runner before and after with synthetic moves (mean lag 16.4 points before, 5.9 after; median lag in time 4.6 ms before, 0.9 ms after; a runner, not a Mac with a display); a real drag, Bitwig and Reaper are for the owner's hand check.
- **macOS Plugin window** (`docs/plugin-window.md`, macOS): the web app's UI in a WKWebView in a helper process, in a borderless panel kept over the host's view; Apple Silicon, macOS 12 or later. Not tried in a real DAW: the owner's checklist is in `docs/release.md`. The panel is not hidden when the host is not the active application, is meant to stay under a dialog of the host (a window of the host in front of it stays in front: tested with a window of the test's own, not with a DAW's dialogs), and takes the keys only while a text field has focus; the window logs to `~/Library/Logs/Otomancer/ui.log`.
- **Window grey after switching to another program and back, in Bitwig on macOS, when that program is in full screen: a fix the owner has not tried yet** (`docs/plugin-window.md`, Switching to another program and back). The first fix (a staged recovery) did not cure it; the owner's second log did show the cause. With Chrome in a full-screen Space, the panel was ordered in while the host's window was not yet on the active Space, stayed on the other Space "visible" for AppKit and absent from the screen's list, the repeated `orderWindow:` did nothing for it, and the recovery took it for covered by the Space's windows and left it alone. Now: the panel is not ordered before the host's window is in the screen's list; a panel that is visible and not on the screen's list or the active Space while the host is (also 300 ms after the active Space changed) is taken off the screen and ordered again, then through the stages (a fresh panel with the same webview, then the Plugin starts the helper again, once per show and not while a text field has the keys, then it gives up until the next hide or show); a panel that is not on the screen is never "covered", and system windows (layer 20 and above) never count as a cover. Not reproduced in CI (no full-screen program there): the decisions are unit-tested with the owner's window lists, and the stages and the delayed host window are exercised through test hooks. Nothing is done while a text field has the keys, a file dialog is open or the display is asleep; no stage orders the panel to the front of anything, activates an application or takes the keys. The log says each occlusion change, each Space change and the order of the windows around the host's and the panel's (numbers, owner process ids and layers, no titles: `docs/privacy.md`), in two budgets so that ordinary events cannot use up the lines about a stuck panel. Small rules added once the owner had confirmed it: a host window absent from the screen's list for 3 s no longer holds the panel back (logged once, ordered as before); a panel in the list but off the active Space (a host window on all Spaces) is only reordered, never replaced or the helper restarted; the Space-change re-check also runs at 800 ms; one screen-list query a tick; nothing is done while the screen is locked or the screen saver runs. Hand check: `docs/plugin-window.md`, M-switch, also with Chrome in full screen.
- **Known issue (macOS, cause unknown):** seen once in Bitwig, with the Plugin window maximised to fill the screen, the first switch to Chrome in full screen showed the Otomancer window and not Chrome; later switches worked. The log showed the host window listed on the destination Space before the helper's reorder. Not compared with another maximisable plug-in; not worked around (`docs/plugin-window.md`, macOS).
- **Not established:** why the spike's window stayed grey in Bitwig, and why Bitwig could not add its helper VST3. 
- **Library, keys and Generation on macOS** (#36, `docs/privacy.md`, `docs/plugin-window.md`): provider keys are kept in the login Keychain (one item, made and read by the Plugin host's process, so an upgrade of the ad hoc signed Plugin changes nothing; another DAW is asked by macOS, and until that is answered it cannot read them), or, where there is no usable Keychain, in `keys.json` (mode 0600). A Keychain that does not answer within ten seconds (a dialog nobody answers) or says no never hangs the DAW and never puts the keys in a file: the read or the save fails and the page says so. Keys that could not be read are never replaced: the window says so, and saving is refused until a read works or the keys are forgotten (all platforms). A `keys.json` from an earlier macOS window is moved into the Keychain when read, and deleted only after the Keychain gave back the same text. The Library, settings and MIDI bindings reach other instances (looked at four times a second; no watcher yet). CI tests the real Keychain on macOS arm64 under a service name of its own. Not tried by anyone: a real DAW, the dialogs, Generation with a real provider (owner's list M1 to M7).
- **Reference image on macOS** (#39, `docs/plugin-window.md`, Images on macOS): the file picker is an open panel of the helper's own (above the host's window, not modal, so a dialog is never taken for a hung helper; the helper activates itself for it and gives the activation back to the host), paste is offered (the helper now has an Edit menu, without which Cmd+V, Cmd+C and Cmd+A did nothing in any text field of the macOS window; checked with key events made in the helper's process, not with a real keystroke), drag and drop is not offered and drops are cancelled, HEIC attaches. CI (`plugin_macos_image_test`, macos-15 arm64) runs a text and an image Generation from the window against a stand-in endpoint. WebKit's JPEG encoder on macOS writes an Exif block (image size and colour space) and an empty Photoshop IPTC block (no GPS); the test reads them. What CI could not do: choose the file inside the panel (the panel is a process of the system's), a real drag, a DAW.
- **A host with no `clap.timer-support` gets the macOS window too** (`docs/plugin-window.md`, The timer): the Plugin drives the window with a `CFRunLoopTimer` of its own in the common modes of the host's main run loop, stopped when the window closes or the instance is destroyed, and uses the host's timer when it has one. The macOS window and its helper now write the one `ui.log` of the diagnostic log (`~/Library/Logs/Otomancer/ui.log`, `ui.1.log`, the privacy rules of `docs/privacy.md`), which says whether the host offers timers (`host get_extension id=clap.timer-support offered=...`) and which timer ran. Tested on the real window with a host that offers none, and not tried by hand in Bitwig or Reaper.

## 1.3.0 — the Plugin window on Windows

The Plugin has its window on Windows too. There is still none on macOS.

- **Windows Plugin window** (`docs/plugin-window.md`, Windows): the web app's UI in a WebView2 webview in the host's process: Perform, Generate with the editor and undo, Morph with Capture, the Library shared by every instance, per-machine settings and MIDI bindings, a remembered window size, and Generation with your own provider key. It needs the WebView2 runtime; without it the Plugin plays and the window says what to install.
- **Keys on Windows** are kept in Credential Manager, never in a file.
- **Reference image on Windows:** the file picker (Windows' own dialog) and paste; drag and drop is not offered.
- **Hosts without timers:** Bitwig 6.1.10 on Windows offers no `clap.timer-support`; the Plugin then drives its window with a timer of its own. Linux and macOS still need the host's.
- **Diagnostic log on Windows:** `%APPDATA%\Otomancer\Logs\ui.log` records the host's calls to the window and the WebView2 steps, never page messages, keys or prompts (`docs/privacy.md`). Attach it to a bug report.
- **Fix, local endpoints in the Windows window:** an older WebView2 runtime (Chromium 131) threw on `targetAddressSpace: 'loopback'` before any request, so Ollama, LM Studio and custom loopback endpoints failed with "could not be reached".
- **macOS bundles are signed as a whole** (ad hoc, `scripts/sign-macos.sh`): the 1.2.0 bundles were not sealed. They are still not notarized, so the `xattr` command of INSTALL.txt is still needed.
- **In Bitwig** a Plugin installed as both CLAP and VST3 may show only as CLAP.

### Checked by hand

The owner, on Windows, in Reaper and Bitwig: the window opens (CLAP and VST3; in Bitwig the VST3 was seen with the CLAP removed), a key is saved and found again after restarting the DAW, a Generation and a Refinement run, the keyboard goes to the Prompt while it has focus and to the DAW otherwise, and the Library is shared between the two hosts. The provider used was not recorded.

### Not tested

On Windows: a Reference image in a DAW (file picker and paste), a drag onto the window, a local runtime, display scaling across two monitors, a machine without the WebView2 runtime, and opening a project saved by 1.2.0. Each provider one by one. The browser checks of the web app were not repeated. macOS was not tried.

## 1.2.0 — Reference image

A picture can now inspire a sound, in the web app (https://otomancer.app, there since 2026-12-23) and in the Linux Plugin window. The release bar (the blind matching test, `docs/reference-image.md#release-bar`) passed with 17 of 24 on `gpt-6.2-sol`.

- **Reference image** (`docs/reference-image.md`): one image, with or without a Prompt, inspires a new sound in the web app and in the Plugin window (Linux). Attach it with the file picker, paste, or drag and drop (the Plugin window has the picker only). The page makes a reduced JPEG copy (long side 768 px, no metadata, GPS position included); the original file never leaves the device.
- **Generation:** every Variation of an image request gets the image and returns an **Image reading** (on the card, in Provenance, in Library search, and in the text chain of a Refinement, which sends no image). Text-only requests and `contractVersion` are unchanged; image requests add `imageContractVersion`. Anthropic, OpenAI, Gemini and OpenAI-compatible adapters place the image. A model that refuses it gives the new `image_rejected` failure: no retry, no schema fallback, and a card that offers another model or the text alone.
- **Library:** the Generation record keeps one 256 px thumbnail (a backup includes it and says so; share links and single-sound exports never do). With provenance on, they carry the Image reading, and the toggle's label names it.
- **UI texts** for all of it are in the seven languages (the same caveat on non-reviewed translations applies).

### Evaluation

`contractVersion` (`c1-e7a4fab0`) and `schemaVersion` (1) are unchanged, so the figures of the 1.0.0 run `2026-12-20_gpt-6.2-sol` still hold for text Generation in the web app, and Patches, share links, projects and Library backups load as before. Images were evaluated by the matching run `2026-12-23_gpt-6.2-sol_matching`: one model, one listener, the second listening session (the first scored 9 of 24 and was set aside because the task was misunderstood; the answers had been shown in between, and the listener states they did not consult them).

### Checked by hand

The owner, on Linux, in Reaper and in Bitwig, with real keys: Generation with Anthropic, OpenAI and Gemini, a Refinement, the key found again after restarting the DAW, a window closed during a Generation, and a Reference image chosen with the file picker.

### Not tested

- **Images** on Anthropic, Gemini and OpenAI-compatible endpoints are not recorded as tried: live image tests are on OpenAI, and what each says when it refuses an image is taken from documentation.
- **macOS and Windows Plugin builds were never run by hand.** macOS is experimental. The Plugin has no window there.
- **Linux Plugin:** the other checks of `docs/release.md` (CLAP and VST3 scan, automation recording, preset browser, two instances, closing and reopening the window ten times, a project saved by 1.1.0) are not individually reported.
- The other browsers of the release checklist and a screen reader were not tried with images. MIDI learn was not tried with a real controller, the Daisy Seed3 was never run, and five of the seven UI languages are not reviewed by native speakers.

## 1.1.0 — Plugin

The web app plus the first release of the **Plugin** (CLAP and VST3 instrument, `plugin/`). Still no hardware build.

### What it is

- **The Plugin**, built with clap-wrapper over the same C++ core as the web app, as an instrument for a Plugin host (a DAW). Identity per [ADR 0006](docs/adr/0006-plugin-scope-and-identity.md) and permanent: vendor `Otomancer`, CLAP id `app.otomancer.otomancer`, VST3 class UID `6F84A5CE3989591A9AB8D25A36C934A3`.
  - **Sound and host:** plays the default Patch from the DAW's notes, pitch bend, mod wheel and sustain; follows the host's tempo and transport (which never starts a Pattern); renders blocks of any size, never allocates while processing, runs at sample rates up to 192 kHz.
  - **Host parameters** (`docs/plugin-parameters.md`): Macro 1-4, Morph position and Output volume (-60 to +6 dB), with permanent ids; MIDI CC 16-19 (Macros) and 20 (Morph position) move them and tell the host, so a DAW records them while its automation is writing. Morph position never engages Morph.
  - **State** (`docs/plugin-state.md`): each instance saves Patch A and B, Macro names, the Morph state and the host parameters in the project; a reopened project sounds the same. The Patch layout is append-only across `schemaVersion`s (the schema generator fails on any other change, `schema/layout-history.json`) and the core loads a shorter blob from an older `schemaVersion` with the defaults, so a later release can load the projects this one saves.
  - **Factory Patches in the host's preset browser** (`docs/plugin-presets.md`): the 25 Factory Patches, named in English, through CLAP preset discovery and, through clap-wrapper, a VST3 program list.
  - **The window, Linux only** (`docs/plugin-window.md`; X11 or XWayland hosts; none on Windows or macOS): the web app's UI in a webview in a helper process (`otomancer-ui-helper`), embedded, so the window itself loads nothing from the network (only the provider calls of Generation do). It has Perform mode and Generate mode with the full parameter editor and undo (the undo stack is not saved in the project), Morph and Capture, and the Library. Macro moves are host gestures; automation, CCs and a preset chosen in the host show in the window at once. Without `libwebkit2gtk-4.1` the Plugin still plays and the window says what to install.
  - **Library on disk, shared by every instance** ([ADR 0004](docs/adr/0004-plugin-library-on-disk.md)): one JSON file per entry in a per-user folder, also shared with another Plugin host running at the same time. Export writes into the downloads folder; a share link from the web app is pasted into the Library drawer; a Library export moves between the web app and the Plugin by file.
  - **Settings and MIDI learn** (`docs/plugin-midi.md`): one `settings.json` in the per-user folder, shared by every instance; MIDI and Language only. The bindings apply with the window closed, with pickup, and a learned CC moves the host parameter and is recorded by the DAW.
  - **Generation in the window** (`docs/privacy.md`): the Prompt, Variations, Refinement and the thread, with the web app's adapters and `fetch` from the window. Your own API key is kept in the OS keychain (libsecret on Linux) or, with no keyring running, in `keys.json` readable by the user alone; shared by every instance, never in the window's own storage. Not in the Plugin: OpenRouter connect, links that open pages (shown as addresses), the loudness correction of Variations.
- **Plugin archives** per OS (`otomancer-plugin-1.1.0-linux.tar.gz`, `-windows.zip`, `-macos.tar.gz`: the `.clap`, the `.vst3` and `INSTALL.txt`), built by CI. **Nothing is signed**: macOS quarantines the download (the command is in `INSTALL.txt` and the README), Windows SmartScreen warns.
- **The web app** is the same product, with fixes (see below). `schemaVersion` 1, Factory Patch slugs and the Generation contract (`contractVersion` `c1-e7a4fab0`) are unchanged, so Patches, share links and Library backups of 1.0.0 load as before.
- **Showcase site** (`site/`, first included in a release): one static English page with a clip for each Factory Patch, with a short section saying Otomancer is available as a Plugin, linking to the README's install steps. Published by `deploy-site.yml` to its own Pages project when `main` changes, not on the tag.

### Changes for web app users

- **Macro knob:** a press on the centre line of the knob's needle (where it stands at the default position) did nothing; it now starts the drag. This was a 1.0.0 bug.
- **Noise level no longer depends on the sample rate.** White noise has a fixed level per sample, so Patches with noise were quieter at higher rates. The noise gain now carries sqrt(rate / 48 kHz): identical at 48 kHz (the Factory Patches' calibration, the renders and the evaluation run are unchanged), about 0.4 dB quieter at 44.1 kHz, 3 dB louder at 96 kHz than in 1.0.0, for Patches that use noise. FM aliasing in two Factory Patches (`midnight-chandelier`, `sporelight-planet`) is documented, not changed.
- **Library storage refactor:** the Library sits behind a `LibraryStorage` interface (IndexedDB is one backend). The database name, version and layout are the same, so nothing migrates and existing Libraries are untouched.
- **Sample rates above 96 kHz:** the core used to clamp the rate at 96 kHz (wrong pitch on an AudioContext above it); it now runs up to 192 kHz.
- **State accepts changes from outside** (a Patch load, Macro positions, the Morph position) through the engine host interface; the web app reports none, so nothing changes in the browser.
- New UI texts for the Plugin window were added to the seven languages (the same caveat on non-reviewed translations as 1.0.0 applies).

### Evaluation

None for this release. `contractVersion` (`c1-e7a4fab0`) and `schemaVersion` (1) are those of the 1.0.0 run `2026-12-20_gpt-6.2-sol` (`eval/runs/`), so its figures still hold for the web app's Generation; they say nothing about Generation in the Plugin window.

### Not tested

- **macOS and Windows Plugin builds were never run by hand**, and **CI on the three OSs has never run** before this release: the first run on Windows and macOS is the tag's. The Windows and macOS builds may fail to build, validate or load. macOS is experimental. The Plugin has no window there.
- **Linux Plugin:** the owner tried it by hand in a Plugin host and it works. The check was not itemised: nothing is certified per host, and the Reaper and Bitwig checks of `docs/release.md` (CLAP and VST3 scan, automation recording, preset browser, two instances, closing and reopening the window ten times, a project saved by an earlier version) are not individually reported. There is **no earlier Plugin release**, so opening a project saved by a previous version was not tried. Beyond that it was checked with the test suites, clap-validator, pluginval (with its editor tests on a virtual display) and a test that opens the real window on a virtual X display.
- **Generation in the Plugin:** no real provider was called and no real keyring was used. Whether the webview's origin is accepted by each provider is unknown (a native proxy is the fallback and is not built). Tests used a stand-in provider.
- **MIDI learn** was not tried with a real controller; the folder watch behind the shared Library is Linux only.
- Unchanged from 1.0.0: Anthropic and Gemini adapters verified only against scripted streams; a single listener in the blind listening; Daisy Seed3 never run (no hardware claim); five of the seven UI languages not reviewed by native speakers; no browser or version certified (Chromium first tier, Firefox second, Safari third, no Web MIDI).

## 1.0.0 — web app

First release. Otomancer v1 is the **web app only**: no plugin and no hardware build.

### What it is

- A browser synthesizer programmed with words: Generation of Patches from a Prompt, Variations, Refinement, Morph between two Patches, Macros, Patterns, Perform mode, a local Library with export, import and share links.
- 25 Factory Patches (CC0), usable without a key. Their slugs are frozen from this release (`docs/factory-patches.md`). `schemaVersion` 1.
- Seven UI languages (English, Italian, French, Spanish, German, Japanese, Simplified Chinese).
- No backend, no analytics; the user's own API key stays in the browser (`docs/privacy.md`).

### Evaluation

Run `2026-12-20_gpt-6.2-sol` (`contractVersion` `c1-e7a4fab0`), `eval/runs/`: 100 % success after retry, 93.2 % of Generations inside the loudness window, 11.2 s median latency per Variation, **61.4 % usable against a 60 % bar**.

### Not tested

- **Anthropic and Gemini models**: their adapters were verified only against scripted streams, never in a full live Generation. Only `gpt-6.2-sol` went through the evaluation run.
- The blind listening had **a single listener**.
- **Daisy Seed3**: the benchmark firmware was never built against libDaisy or run on a board. No hardware figure exists, and v1 makes no hardware claim.
- French, Spanish, German, Japanese and Simplified Chinese texts have not been reviewed by native speakers.
- Browsers: after the deploy the owner tried the app by hand on https://otomancer.app and found it working. The check was not itemised per browser, so no browser or version is certified here; Chromium is the first tier, Firefox the second, Safari the third (no Web MIDI).
