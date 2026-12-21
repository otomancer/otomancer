# Release checklist

The procedure of the v1 release (ticket 35), for the next one. Nothing here changes the product.

1. **Evaluation.** A full run with blind listening on **every curated model** ([When evaluation runs](testing.md#when-evaluation-runs)). If `contractVersion` changed after the last run, that run no longer covers the release: run again or do not ship it. The committed report is the only source of any figure quoted in the README, the release notes or the site.
2. **Clean checkout.** `pnpm install --frozen-lockfile` and the whole of `pnpm build` on the commit to be tagged, with the pinned Node 26, pnpm 10 and Emscripten 7.0.5. CI on that commit is green.
3. **Freeze.** Slugs of `content/factory-set.json` with `freezeOnRelease: true` stay as they are; a new slug is added for a changed sound ([Factory Patches, Content files](factory-patches.md#content-files)). `schemaVersion` and `contractVersion` in the tag are the ones of the evaluation run.
4. **Version and notes.** Version number, a tag on `main`, `CHANGELOG.md` (what it is, what is untested), the README status line.
5. **Deploy** to Cloudflare Pages at https://otomancer.app. Pushing the tag `vX.Y.Z` runs `.github/workflows/deploy.yml`, which builds `web/dist` (`pnpm build:web`) and publishes it with the headers of `web/public/_headers`. One-time setup: the Pages project `otomancer` (direct upload), the custom domain `otomancer.app` on it, and the repository secrets `CLOUDFLARE_API_TOKEN` (Pages edit only) and `CLOUDFLARE_ACCOUNT_ID`. On the deployed URL check:
   - the page carries the CSP of [Privacy](privacy.md#site-hardening) with no relaxation, and `frame-ancestors` as an HTTP header if the host allows it;
   - `otomancer_core.wasm` is served as `application/wasm`, and the audio worklet loads;
   - Init plays a note; a Factory Patch loads; Settings saves a key in the browser; a real Generation with a real key works end to end; export, import and a share link round-trip;
   - the README's claim about offline use is still true (the app has no service worker: it needs one load with a network).
6. **Browsers.** The documented minimum browsers by hand on the deployed URL: sound, MIDI where supported, share link, export and import. List the results in the release notes.
7. **Plugin.** Pushing the tag `vX.Y.Z` also runs the `plugin` job of `.github/workflows/ci.yml` on Linux, Windows and macOS (build, tests, clap-validator, pluginval) and the `release` job attaches one archive per OS (`otomancer-plugin-X.Y.Z-linux.tar.gz`, `-windows.zip`, `-macos.tar.gz`: the `.clap`, the `.vst3` and `INSTALL.txt`) to the GitHub Release, creating it if it does not exist; every CI run keeps the same archives as artifacts. Check that all three jobs are green and the three archives are on the Release, then by hand, on the Linux archive and the Windows one if you have the machines (macOS is experimental, try it if you can), in **Reaper and Bitwig**:
   - the Plugin loads from the copied files (`INSTALL.txt`) and scans without errors, as CLAP and as VST3;
   - a MIDI clip plays the default Patch; pitch bend, the mod wheel and the sustain pedal act; the sound follows the host tempo and stops with the transport;
   - the six host parameters (Macro 1-4, Morph position, Output volume) appear in the host's list and their automation moves the sound (the Macros only with a Patch that has Macro targets, which the Plugin loads only from the preset browser until the editor exists: pick a Factory Patch with Macro targets, or check Output volume; Morph position must change nothing); with the track's automation writing, CC 16-20 from the track make the lanes move and record ([host parameters](plugin-parameters.md));
   - the 25 Factory Patches are in the host's preset browser, as CLAP in Reaper and Bitwig (named in English, no User Library entries) and as VST3 in a host that shows VST3 programs; choosing one changes the sound, the Macro names and the Macro positions, and keeps the output volume ([Plugin presets](plugin-presets.md));
   - two instances play at once, and the project closes and reopens without a crash;
   - **open a project saved by the previous version** of the Plugin: the instance loads, with the same sound and the same parameter values (the Patch blob and the state are append-only, [ADR 0003](adr/0003-plugin-state-json-plus-append-only-blob.md)); until a first release exists there is no previous version, say so in the release notes;
   - on macOS, the quarantine command of `INSTALL.txt` is enough for the host to load the files; on Windows, SmartScreen can be passed as `INSTALL.txt` says.
   List the results (and what was not tried) in the release notes.
8. **Hardware.** The README and `docs/` claim nothing about the Daisy unless ticket 32's figures are recorded.
