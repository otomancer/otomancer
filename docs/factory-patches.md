# Factory Patches and few-shot set — v1

Status: decided in *Factory Patches and few-shot set* (`.scratch/llm-synth/issues/16-factory-patches.md`). Builds on [Patch schema v1](patch-schema.md), [Generation contract v1](generation-contract.md) and [Library v1](library.md). Terms follow `CONTEXT.md`.

This document fixes the **rules** for the factory set: how many Patches, which slots, how they are produced, the loudness reference, the few-shot Prompts and the localization of factory text. The Patches themselves are produced during implementation, on the real core. The JavaScript prototype only approximates the Engine, and its loudness differs.

## The set

- **Init** (`factory:init`): every parameter at its default, dry. It is listed first. It is the only factory Patch with **no Prompt and no Explanation** in its provenance, so refining Init takes the "Patch with no Prompt" path of the [Generation contract](generation-contract.md#refinement).
- **24 slots**, weighted towards the project's priority on atmospheres and evolving textures. 10 of them have a Pattern, so generative mode can be found without an LLM.

| # | family | brief (binding) | Pattern | few-shot | starting point |
|---|---|---|---|---|---|
| 1 | pad/texture | slow, shimmering glacier pad | — | ★ | prototype *Glacier Pad* |
| 2 | pad/texture | evolving wavetable texture | — | | prototype *Tidal Spectra* |
| 3 | pad/texture | warm analog string pad | — | | |
| 4 | pad/texture | dark cathedral drone | drone | | |
| 5 | pad/texture | breathing wind-and-noise texture | — | | |
| 6 | pad/texture | glassy FM pad with bell overtones | — | | |
| 7 | pad/texture | alien landscape, slow LFOs | — | | |
| 8 | pad/texture | vocal pad, filter moving between vowels | — | | |
| 9 | pad/texture | cloud of delay and reverb | drone | | |
| 10 | bass/lead | fat, rubbery, funky bass | — | ★ | prototype *Rubber Bass* |
| 11 | bass/lead | aggressive sync lead | — | | prototype *Sync Lead* |
| 12 | bass/lead | deep sub bass | — | | |
| 13 | bass/lead | acid bass sequence | sequence | | |
| 14 | bass/lead | mono lead with glide (`legato`) | — | | |
| 15 | plucked/percussive | glassy pluck | sequence | | prototype *Glass Pluck* |
| 16 | plucked/percussive | wooden kalimba arpeggio | arp | ★ | |
| 17 | plucked/percussive | FM bell | — | | |
| 18 | plucked/percussive | percussive sequence of clicks and wood | sequence | | |
| 19 | plucked/percussive | harp arpeggio | arp | | |
| 20 | FX | broken radio searching for a station | — | ★ | prototype *Radio Static* |
| 21 | FX | riser / sweep | — | | |
| 22 | FX | underwater bubbles, steps with probability | sequence | | |
| 23 | FX | sci-fi alarm | sequence | | |
| 24 | FX | distant rain and thunder | drone | | |

- The brief is binding. The final name is chosen when the Patch is made.
- Every factory Patch fills all 4 Macros, each with targets and a name taken from its Prompt's imagery.
- A Patch with no Pattern stores `mode: off`. The `tempo` matters only for Patches with a Pattern or with synced LFOs or delay.

## Few-shot set

The few-shot set is a **strict subset** of the factory Patches: the 4 marked ★. Its Prompts are the curated Prompts of those Patches. There is one source of truth.

| slot | Prompt (verbatim, part of `contractVersion`) |
|---|---|
| 1 | `glacier at dawn — slow, shimmering, endless` |
| 10 | `fat rubbery bass that bounces, funky and round` |
| 16 | `wooden kalimba notes rippling up and down like water drops` |
| 20 | `a broken radio hunting for a station in the middle of a storm` |

- **Order**: as listed. The membership and the order live in `content/few-shot.json` (4 slugs), which belongs to the contract. A factory Patch carries no "few-shot" flag of its own.
- **What the set shows**:
  - exactly **one** non-null `pattern` (slot 16, `arp`); the other three are `null`. This keeps the LLM from treating a Pattern as normal;
  - all 4 Macros filled, 2–6 targets each, named from the Prompt's imagery;
  - an Explanation of 2–4 sentences;
  - no Refinement example (it would cost ~3k tokens); the Refinement rules in the system prompt are enough.
- **Language**: the set is **always in English**, whatever the UI language. The cached prefix is then identical for every user, and `contractVersion` does not multiply by seven. The language rule ([Generation contract, Language](generation-contract.md#language)) is taught by the system prompt alone. *Test and evaluation strategy* checks it with Prompts in all seven UI languages. If it fails, one example moves to another language, with a `contractVersion` bump.
- **Shapes**: the build renders each example in both LLM-facing shapes (`fixed` and `arrays`) from the same Patch JSON, with the generated mapping. There is no Macro `value`, and `pattern: null` stands for off.
- **Budget**: ~0.8–1.5k tokens per example (measured in *Structured-output spike with the real Patch schema*), so ~4–6k for the set, within the ~6–8k prefix budget.
- **Changing** a few-shot Patch, its Prompt, its Explanation or the list bumps `contractVersion`.

## Production

The few-shot set belongs to the Generation contract, and the contract is needed to generate the rest. So production runs in two steps.

1. **Few-shot first, by hand, on the real core.** The 4 few-shot Patches are made by hand, starting from the prototype Patches named in the table and translated to the real core. They are levelled (see [Loudness reference](#loudness-reference)), and their Explanations are written. This fixes `contractVersion`.
2. **The other 20 slots, from the final contract.**
   - Each slot gets a Prompt written to its brief (see [Writing rules](#writing-rules)).
   - One Generation per slot runs with the default model and 4 Variations.
   - The curator picks a Variation by ear, edits it by hand, and levels it.
   - The chosen Variation's Explanation is edited to describe the final Patch, edits included.
   - This batch doubles as the first real evaluation run of the contract. Its Generation records are kept as evaluation run 0 ([Test and evaluation strategy, When evaluation runs](testing.md#when-evaluation-runs)).

- **Curator**: the project owner. Final approval is by listening.
- **Starting material**: the 6 hand-made prototype Patches (branch `prototype/engine-sound`) cover slots 1, 2, 10, 11, 15 and 20 as drafts. Every Patch is still re-levelled and re-checked on the real core.
- **Acceptance**: every factory Patch passes `validation` with the factory rules (reject, never repair), renders with no NaN, no clipping and no silence, and lands inside the loudness reference.

## Curator's workflow (the 20 batch slots)

The slot table lives in `content/factory-set.json` (briefs, Patterns, the 20 batch Prompts, and the slug of each slot once it exists). The Prompts there are the **binding briefs written out under the [writing rules](#writing-rules)**; a test keeps them to 5–15 words, free of parameter names and jargon, unique, and apart from the few-shot and evaluation Prompts. The 4 few-shot slots keep their Prompts in their Patches, once.

Needs `pnpm build:native` and one API key in the environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`).

1. **Run 0.** `pnpm eval --factory-batch --provider <name> [--model ID]` (the provider's default model if no `--model`). It makes 1 Generation × 4 Variations for each of the 20 batch slots (80 calls), with no noise-floor repeat, and writes `eval/runs/<date>_<model>_run0/`. Automatic metrics only: the report says "Run 0" and is judged against no bar. Commit `run.json`, `records.json`, `patches/`, `results.json`, `metrics.json`, `report.md`; the renders stay out of git. `--only slot-02,slot-03` repeats single slots.
2. **Listen.** The renders are in `renders/slot-NN_v1..4.wav`; `slot-NN_vK.json` in `patches/` is the Variation. Pick one by ear for each slot.
3. **Edit by hand.** Copy the chosen `patches/slot-NN_vK.json` somewhere (e.g. `/tmp/slot-02.json`) and edit the copy: the Patch (it can be opened in the app through import) and its name, 4 Macros with targets, and the Pattern the table asks for. Edit `provenance.explanation` so it describes the final Patch, edits included, in 2–4 sentences naming the Macros. Do not level by hand.
4. **Add it.** `pnpm factory:add --slot N --from /tmp/slot-02.json --slug <slug>`. The tool:
   - levels the Patch to −18 LUFS ± 1 changing `voice.level` only, with the render tool on the standard test signal;
   - checks that all 4 Macros have a name and targets, that the Pattern mode is the table's (`off` where the table has none), that the name has 1–3 words and is unique in the set, and that the Explanation has 2–4 sentences and names every Macro;
   - sets the provenance Prompt to the slot's Prompt;
   - writes `content/factory/<slug>.json`, records the slug in `content/factory-set.json` with `freezeOnRelease: true`, and rewrites the bundle in `web/src/factory/factory.ts` (Init first, then slot order).
   It does every check, the levelling and the new bundle before writing anything, and writes nothing if one fails; it lists every problem. `--force` on a slot that already has a slug also removes the old `content/factory/<old>.json`. Fix the copy and run it again. A slot's slug cannot be changed without `--force`.
5. **Check the set.** `pnpm factory:check` validates Init and the 24 slots: factory validation (reject, never repair), the checks above, the loudness reference, and that the bundle matches the files. It lists each slot as `ok`, `MISSING` or `INVALID` and exits 1 until all 24 + Init pass. `--no-render` skips the loudness renders. It is **not** part of `pnpm build`: CI (`pnpm build`) only needs what exists to be valid and bundled, so it stays green while slots are missing. `pnpm check:renders` and `pnpm check:parity` already cover every file in `content/factory/`.
6. **Translate.** `pnpm check:i18n` now fails until `content/factory/i18n/<lang>.json` has an entry for the new slug in each of the six languages: `{ "name", "macros": [4 names], "prompt", "explanation" }`, written under the glossaries of [Localization v1](localization.md#terminology-glossary). The few-shot slugs have no overlay and stay English.
7. **Approve by ear**, then record the slugs as frozen on release.

**Slugs.** A slug is recorded in `content/factory-set.json` when its slot is added, with `freezeOnRelease: true`, and is **to be frozen on release** (see [Content files](#content-files), Stability): until then `--force` can replace it, after release it must not change. Choose it for the sound, not for a translation.

## Loudness reference

The core does no loudness normalization ([Patch schema, Not in the Patch](patch-schema.md#not-in-the-patch-fixed-by-the-engine-or-the-app)), so the LLM learns a sensible level from the examples.

- **Measure**: integrated loudness per ITU-R BS.1770 (K-weighted, LUFS), on the native offline render of the core.
- **Test signal**:
  - Patches without a Pattern: the chord C3–E3–G3 (MIDI 48, 52, 55) at velocity 100, held for 2 s, then released. The render continues until silence (−90 dBFS) or 6 s after release, whichever comes first;
  - Patches with a Pattern: the Pattern runs for 4 bars at the Patch's own `tempo` on its stored chord, with no keys held, then the tail as above.
- **Target**: **−18 LUFS ± 1** for every factory Patch, few-shot included.
- **Levelling** uses **`voice.level` only**, so the examples show a consistent use of that one parameter. Nothing else is changed to level.
- LLM output is accepted within **−18 LUFS ± 6**, brought into the window by the app's level correction on the LLM path, which measures with this test signal ([Test and evaluation strategy, Loudness window](testing.md#loudness-window-where-it-is-enforced)).

## Writing rules

- **Prompt**: 5–15 words of imagery and mood, written the way a user would write it. No parameter names and no synthesis jargon.
- **Explanation**: 2–4 sentences. It links the Prompt's imagery to the choices (source, movement, space) and names the Macros.
- **Name**: 1–3 words, evocative, unique within the set.
- **Source language**: English for every factory text.

## Content files

| path | content |
|---|---|
| `content/factory/<slug>.json` | one Patch in the "Patch with provenance" shape ([Library, Export and import](library.md#export-and-import)): the Patch plus a provenance with the curated Prompt and Explanation (none for `init`) |
| `content/factory/i18n/<lang>.json` | the translation overlay for one language, keyed by slug |
| `content/few-shot.json` | the ordered list of the 4 few-shot slugs |
| `content/factory-set.json` | the 24 slots: brief, Pattern, slug (once made), and the Prompts of the 20 batch slots; read by the harness (run 0) and the curator's tools |

- Licence: **CC0**, like all factory content.
- The build bundles `content/factory/` into the read-only factory asset ([Library, Factory Patches](library.md#factory-patches)) and renders the few-shot examples into the contract's prefix.
- **Frozen at v1.** The 24 slugs with `freezeOnRelease: true` in `content/factory-set.json` are frozen from the v1 release, plus `init`: glacier-pad, melting-mosaic, candlelit-bow-pulses, breathing-vault, dry-grass-wind, midnight-chandelier, sporelight-planet, choir-behind-mist, cloud-bells, rubber-bass, cathedral-slash, foundation-rumble, concrete-afterhours, lone-valley-whistle, glass-on-stone, kalimba-ripples, breathing-temple-bell, hollow-log-drummers, moonlit-harp, radio-static, pressure-break, deepwater-bubbles, corridor-distress-code, distant-thunder. From the v1 tag a change to the sound of any of them is a new slug, not an edit; `--force` is no longer used on them.
- **Stability**: once released, a slug's sound is **frozen**. Only automatic schema migrations may change it. To fix a sound, add a new slug and remove the old one, following the Library's removal rules (orphaned favourites are dropped). If the slug was a few-shot example, `contractVersion` is bumped.

## Localization of factory text

v1 ships in seven languages: English (source), Italian, French, Spanish, German, Japanese and Chinese. The app-wide part (framework, detection, terminology, fonts, layout) belongs to *Localization in seven languages*.

- **What is translated**, per slug: `name`, the 4 Macro names, `prompt` and `explanation`. The sound and the slug are not.
- **Overlay**: `content/factory/i18n/<lang>.json` maps each slug to its translated texts. The Library rail, the design panel and the provenance view show the UI language. A missing string falls back to English.
- **Outgoing copies**: a factory Patch leaving the Library (loaded, exported, shared, saved as an edit) carries the texts the user sees: the translated name and Macro names, and the translated Prompt and Explanation in provenance. The content hash ignores all display text ([Library, Library entry](library.md#library-entry)), so translations of the same factory Patch are one sound.
- **Refinement** of a factory Patch sends the Prompt and Macro names the user sees, in the UI language. The output language follows the instruction, as before.
- **The few-shot set is never translated** (see [Few-shot set](#few-shot-set)).
- **Production**: an agent produces the translations during implementation, using the per-language terminology from *Localization in seven languages*. The owner reviews Italian. Native review of the other five languages does **not** gate v1. That is a known risk, left to community corrections under CC0.
