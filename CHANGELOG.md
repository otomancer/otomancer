# Changelog

## Unreleased

- Plugin state: each instance saves Patch A and B (blob, JSON untouched, Macro names), the Morph state and the six host parameters in the project (CLAP state extension, so VST3 too), and a reopened project sounds the same with no Library and no editor; an older `schemaVersion` blob loads with the defaults (`llm_load_patch_sized` rules), damaged state is refused. Loading while the DAW processes is applied by the audio thread without allocating. See `docs/plugin-state.md`. The core's `Engine::setMacro` gained an immediate form. Checked with clap-validator's state tests and pluginval, not in Reaper or Bitwig; nothing yet puts a Patch into an instance but `Instrument::setPatch` (the editor is stage 1).
- Plugin host parameters: Macro 1-4, Morph position and Output volume (-60 to +6 dB) for the DAW to automate, with permanent ids documented in `docs/plugin-parameters.md`. MIDI CC 16-19 (Macros) and 20 (Morph position) move them and tell the host (gesture and value events) so a DAW records them while its automation is writing. Morph position does nothing while Morph is not engaged and never engages it. The Macro names can follow a Patch on hosts that can rename parameters (`setMacroNames`; no Patch reaches the Plugin yet). Not checked in Reaper or Bitwig.
- CI builds, tests and validates the Plugin (clap-validator, pluginval) on Linux, Windows and macOS, keeps one archive per OS (`.clap`, `.vst3`, `INSTALL.txt`) as an artifact, and a version tag attaches them to a GitHub Release (`pnpm package:plugin`). Unsigned: the README explains the macOS quarantine and Windows SmartScreen; macOS is experimental. The release checklist gains the Plugin's manual checks. `scripts/check-plugin.sh` now runs on all three OSs, and CI installs the pinned clap-validator itself.

- The Plugin, stage 0 first part (`plugin/`): a CLAP and VST3 instrument over the core, built with clap-wrapper. It plays the default Patch from the DAW's notes, pitch bend, mod wheel and sustain, follows the host's tempo and transport (which never starts a Pattern), renders host blocks of any size in pieces, never allocates while processing, and runs at sample rates up to 192 kHz. Identity per ADR 0006: vendor `Otomancer`, CLAP id `app.otomancer.otomancer`, VST3 class UID `6F84A5CE3989591A9AB8D25A36C934A3`. `pnpm build:plugin` and `pnpm test:plugin` (also part of `pnpm build`) build it and run its tests, a parity render against the core, clap-validator and pluginval.

- The binary Patch layout is append-only across `schemaVersion`s: the schema generator fails on any change but new fields at the end (recorded in `schema/layout-history.json`), and the core loads a shorter blob from an older `schemaVersion` with `llm_load_patch_sized`, filling the missing fields with their defaults.
- Showcase site in `site/`: one static English page with a clip for each Factory Patch (rendered by the core), screenshots made by a script, and no third-party requests. Published by `deploy-site.yml` to its own Pages project.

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
