# Contributing to Otomancer

The project is at v1 (the web app; the Plugin in `plugin/` is not released yet), so the most useful contributions are small and concrete.

## Translation corrections

French, Spanish, German, Japanese and Simplified Chinese were drafted by an AI agent and are not natively reviewed. Native-speaker corrections are the most welcome contribution.

- UI texts: `web/messages/<tag>.json` (tags: `en`, `it`, `fr`, `es`, `de`, `ja`, `zh-Hans`).
- Parameter meanings and group names: `schema/i18n/<tag>.json`.
- Factory Patch names, Prompts and Explanations: `content/factory/i18n/<tag>.json`.
- Follow the per-language glossary in [docs/localization.md](docs/localization.md#terminology-glossary) (what synth players in that language actually say), and keep placeholders such as `{name}` unchanged.
- Run `pnpm check:i18n` before opening a pull request.
- **Licensing of translations:** Factory content translations are CC0. By submitting a correction to anything under `content/` you dedicate it to the public domain under CC0 1.0. Corrections to UI texts are contributed under the code license (MIT, per the specification).

## Provider adapters

The Anthropic and Gemini adapters have only been verified against mock streams, not against a full live Generation. Reports and fixes from people with real keys are very useful: say which model you used and include the typed error the app showed. Never paste an API key in an issue.

## Code

- Requirements and scripts: see the README. `pnpm build` runs everything CI runs, and needs no API key.
- Changes to Patch fields go through the schema definition in `schema/`; the generated files are not edited by hand.
- The Plugin is built and checked by `pnpm build:plugin` and `pnpm test:plugin`; its identity (vendor, CLAP id, VST3 UID) is permanent and pinned by tests, see [ADR 0006](docs/adr/0006-plugin-scope-and-identity.md). CI builds and validates it on Linux, Windows and macOS (`.github/workflows/ci.yml`, job `plugin`); `pnpm package:plugin` makes the per-OS archive.
- The DSP core stays plain C++20, float32, allocation-free after init, with no exceptions or RTTI, and is built without `-ffast-math`.
- Terms follow `CONTEXT.md`; design decisions are in `docs/`.

## Showcase site

The one-page site is in `site/` (English only). `pnpm site:build` writes `site/dist/`. The clips (`site/assets/clips/`, one per Factory Patch, rendered with the native core and compressed with `ffmpeg`) are redone with `pnpm build:native && pnpm site:clips`; the screenshots (`site/assets/shots/`, Playwright on the production build, the language model stubbed) with `pnpm build:wasm && pnpm build:web && pnpm site:shots`. Both are committed, so changing the page text needs neither. A push to `main` that touches `site/` or `content/factory/` publishes it (`.github/workflows/deploy-site.yml`).

## New Factory Patches

Use `pnpm factory:add` and `pnpm factory:check`. Factory content is CC0.

## Hardware

If you have a Daisy Seed3 and want to run the benchmark firmware, see [firmware/daisy-bench/README.md](firmware/daisy-bench/README.md); no measurement exists yet.
