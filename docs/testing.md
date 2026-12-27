# Test and evaluation strategy — v1

Status: decided in *Test and evaluation strategy*. Builds on [Generation contract v1](generation-contract.md), [Application architecture v1](architecture.md), [Patch schema v1](patch-schema.md), [Library v1](library.md), [Factory Patches v1](factory-patches.md) and [Input mapping v1](input.md). Terms follow `CONTEXT.md`.

v1 is tested in two halves:

- **Generation evaluation** judges what the LLM produces. It costs money, needs API keys, and is run by hand.
- **DSP core and app tests** are deterministic and run in CI on every push.

## Generation evaluation

### Prompt set

- `eval/prompts.json`, versioned by its own integer `promptSetVersion`, independent of `contractVersion`. The set is frozen: any change bumps `promptSetVersion`.
- **48 Prompts**:
  - **24 in English**: 4 sound families (pads/textures, bass/lead, plucked/percussive, FX) × 3 styles (concrete, imagery, rhythmic) × 2;
  - **14 for the language rule**: 2 in each of the seven UI languages (en, it, fr, es, de, ja, zh-Hans; [Localization v1](localization.md#ui-languages));
  - **6 Refinements** on fixed starting Patches (e.g. darker, brighter, more movement);
  - **4 stress Prompts**: one asking for out-of-range values, one asking for maximal arrays (16 steps, 6-note chord, 4 × 8 Macro targets), one very vague, one outside the domain.
- No Prompt in the set equals a few-shot Prompt.
- Every run is identified by `(promptSetVersion, contractVersion, schemaVersion, provider, model, effort)`.

### Harness

- **`eval/`**: a Node CLI that imports the production `llm` module (adapters, Variation fan-out, timeouts, retries, runaway detection), the LLM-facing mapping and `validation`. It measures the code that ships, not a copy of it.
- **`core/tools/render`**: a native CLI that renders Patches offline to WAV and computes the render metrics below. It uses the loudness test signal of [Factory Patches, Loudness reference](factory-patches.md#loudness-reference).
- Each run writes the full Prompt set with n = 4 Variations (≈ 190 calls per model, ≈ 240 with the noise-floor repeat of each Prompt) to `eval/runs/<date>_<model>/`:
  - the Generation records, in the app's format ([Generation contract, Generation record](generation-contract.md#generation-record));
  - the renders, which are gitignored;
  - a Markdown report with every metric, which is committed.
- The flag (`?unconstrained` in the URL, or `unconstrained` on the resolved provider in tests) forces a provider's **unconstrained JSON mode**, so the [schema-rejection fallback](generation-contract.md#schema-rejection-fallback) is tested even if no provider rejects the schema.

#### Running it

`pnpm build:native` and `pnpm build:wasm` (the evaluation applies the app's level correction, which measures with the WASM core), then `pnpm eval --provider <name> [--model ID]` (run `pnpm eval --bogus` for every option). `<name>` is `anthropic`, `openai`, `gemini` or an OpenAI-compatible preset (`openrouter`, `ollama`, `llamacpp`, `lmstudio`, `custom`); a preset needs `--model`. Keys come only from the environment (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `OTOMANCER_ENDPOINT_API_KEY`); there is no option for them, and they are redacted from what a provider or a model wrote and from every printed error, however short. `--unconstrained` is the harness's form of `?unconstrained`. Such a run gets no default-bar verdict. The levers of a default model (loudness and schema-rejection fallback) are judged only when the run is on the provider's default model, and nothing is judged on a partial or interrupted run.

`pnpm eval --factory-batch --provider <name>` is **run 0** ([When evaluation runs](#when-evaluation-runs)): the 20 batch Prompts of `content/factory-set.json` (ids `slot-NN`) instead of the Prompt set, 4 Variations each, no noise-floor repeat, in `eval/runs/<date>_<model>_run0/`. `run.json` has `"batch": "factory"`, and the run is judged against no bar. The curator's steps are in [Factory Patches, Curator's workflow](factory-patches.md#curators-workflow-the-20-batch-slots).

Each Prompt costs one call more than its 4 Variations: the repeat of Variation 1 that gives the noise floor (`--no-noise-floor` skips it). `--price input,cached,output` (USD per million tokens) turns on the cost estimate; without it none is made, so no price table goes stale in the repo. `--only id,id` is a partial run, judged against no bar.

#### Run directory

`eval/runs/<date>_<model>[_unconstrained][-n]/`; characters outside `A-Za-z0-9._-` in the model id become `-`, and an existing directory is never written into. It is written after every Prompt. The shapes are typed in `eval/src/types.ts`; `runFormat` is 1.

| path | content | committed |
|---|---|---|
| `run.json` | `identity` (the six fields above), `unconstrained`, `partial`, `noiseFloor`, `price`, `startedAt`, `finishedAt`, `complete` | yes |
| `records.json` | the Generation records, in the app's format; a record's `id` is the Prompt id, an `ok` outcome's `entryId` is `<prompt id>_v<1-4>` | yes |
| `patches/<entryId>.json` | the Variation's Patch with provenance, the shape the render tool and the app's import read | yes |
| `results.json` | `prompts[]`: id, `category` (`english`, `language`, `refinement`, `stress`), language, text, per Variation its metrics, the noise-floor repeat, distinctness | yes |
| `metrics.json` | the aggregates and bar verdicts behind the report | yes |
| `report.md` | the report | yes |
| `baselines.json`, `baselines/<prompt id>.json` | per Prompt, the baseline's render checks and how it was made (factory slug and similarity, or keyword rules), the embedding model, and how many curated factory Prompts there were; then each baseline's Patch with provenance | yes |
| `listen-key.json` | which listening item is which: its Prompt, origin (model, nearest-neighbour, keyword) and render | yes |
| `listen-round2.json` | which sounds in `listen/` are Variations, for the second round | no (gitignored) |
| `listening.json` | the scores exported by the listening page | yes |
| `listen/` | what the page reads in the first round: `listen.json` and one copy of each sound under a random name | no (gitignored) |
| `renders/<entryId>.wav` | the standard loudness test signal at 48 kHz, seed 0; `pnpm render patches/<entryId>.json --out x.wav` makes it again | no (gitignored) |

The last five rows are added by [blind listening](#blind-listening). A [matching run](#blind-matching-test-reference-image) has its own files in a directory ending `_matching`. Baseline renders are `renders/<prompt id>_baseline.wav`, and a Refinement's starting sound is `renders/<prompt id>_start.wav` (gitignored like the others).

### Automatic metrics

Per Variation, and aggregated per model:

| metric | definition |
|---|---|
| success after retry | the Variation ends `ok` after at most the one automatic retry |
| failure classes | count per class (invalid JSON, runaway, `max_tokens`, refusal, timeout, …) |
| corrections | entries in the validation report (clamped, truncated, deduplicated, restored); the level correction is counted apart (see *loudness in window*) |
| non-silent | integrated loudness ≥ −60 LUFS |
| no clipping | true peak ≤ 0 dBTP |
| no NaN | no non-finite sample |
| loudness in window | **−18 LUFS ± 6** (−24 to −12), the window for LLM output; factory Patches keep ±1. Measured by the render tool on the Patch the app would show, that is **after** the level correction; the report also gives the share **without** it, and the share of Variations the correction changed |
| language | the language of `name`, Macro names and Explanation matches the Prompt (see [Language rule](#language-rule)) |
| distinctness | see [Contract levers](#contract-levers), Directions |
| latency, tokens, cost | median and p90 per Variation, input/cached/output tokens, cost estimate |

### Loudness window: where it is enforced

- The window is enforced **in the app**, on the LLM path only: every Variation of a Generation and every Refinement result goes through the level correction before it becomes a Library entry or the current Patch. Patches the user loads, edits or imports are never touched.
- Why it exists: evaluation run 0 measured 50 % of the default model's Variations inside the window (40 of 80); 39 of the 40 others were too quiet. The model does set `voice.level` (−9 to −17 dB in those Patches) but not to the loudness it produces. Replayed on run 0 with the final correction: 77 of 80 inside the window, from 40 (see ticket 33).
- **The correction**: render the Variation with the standard loudness test signal, measure it, set `voice.level` towards −18 LUFS (rounded to 0.1 dB, inside the parameter's range), measure again, and add **one** `levelled` entry to the validation report with the loudness before and after (and `voice.level` before and after). Nothing else in the Patch changes.
  - A raise is limited to what keeps the Patch's true peak at **−1 dBTP**, by the loudness test signal's own measurement, so the "no clipping" metric does not regress (on run 0: no Patch above 0 dBTP after the correction); lowering is not limited.
  - A Patch already inside the window is left as it is. A Patch that `voice.level` cannot bring inside (at +6 dB it is still below −24 LUFS) goes as far as it can and the entry says it is still outside: there is no loop.
  - A silent Patch, a measurement that fails or a measurement that runs past its time limit leaves the Variation as it is.
- **The measurement** is `web/src/loudness/measure.ts`, a TypeScript port of `core/tools/render` (the test signal, the tail rule and BS.1770-4 integrated loudness and true peak) over the same WASM core the app plays with, 48 kHz, seed 0. It runs on the main thread in slices of about 12 ms between event-loop turns, so the page stays responsive; audio runs in the AudioWorklet and is not affected. `scripts/test/loudness-parity.test.ts` holds it to the render tool within **0.05 LU** (and 0.1 dB of true peak) on Init, the fixtures, the factory Patches and Patches of a real run, and checks the test signal and the tail against `--write-script` frame for frame. There is no `OfflineAudioContext`: the WASM core is already what `check:parity` verifies against the native build.
- **Budget**: one measurement takes about 0.7 s (a 4-bar Pattern plus its tail: 0.2–0.45 s of rendering, 0.3 s of analysis, 55 ms to start the core), a Patch two, so about 1.5 s and 2.5 s for the slowest Pattern, against a median Variation latency of 10 s. Patches queue one at a time, each with a limit of **6 s**; past it the Variation is shown as it is.
- **In the evaluation**, `pnpm eval` applies the very same correction (`correctLevel` over the WASM core), then renders the corrected Patch with the render tool for every figure of the report. It reports loudness in the window **with and without** the correction; the default bar uses the corrected figure. The correction is called for when more than **10 %** of the default model's Patches are outside the window without it.

### Blind listening

- A static page, `eval/listen/`, loads a run's renders and hides the model and the baselines. Variations and baseline outputs are shuffled together.
- For each item:
  - **fit to the Prompt**, 1–5;
  - **usable**, yes/no ("I would keep it as a starting point").
- For each Generation: **clearly distinct Variations**, yes/no. This is asked in a second round, once the ratings are locked, over the Variations only: asking it earlier would show which sound is the baseline. A Generation with fewer than two successful Variations is not asked about and counts as **not** distinct.
- A Refinement shows its starting sound as a labelled reference.
- Listener: the project owner. Two or three more listeners are optional and never block a release; the report takes one listener's scores.
- Scope: the Prompt set without the stress Prompts.

#### Listening to a run

1. `pnpm build:native`, then `pnpm eval:listen prepare <run dir>`. It makes the baselines, renders them with the same test signal as the Variations and writes `<run dir>/listen/`.
2. Open `eval/listen/index.html` in a browser (from disk, no server) and choose that `listen` folder. Choices are kept in the browser, so listening can be split over several sittings. After locking the ratings, choose the run's `listen-round2.json` when the page asks for it.
3. **Export scores**, then `pnpm eval:listen scores <run dir> <downloaded listening.json>`. It writes the scores into the run and the report again.

Preparing again starts a new session with new names, so earlier exports no longer apply; it is refused once `listening.json` is in the run.

The report then has:

- **usable %** over the model's items, against the default bar;
- **mean fit** of the model and of the nearest-neighbour baseline on the new Prompts: the mean over Generations of each one's mean, both over the same Generations;
- the same for Refinements against the keyword baseline, reported and not judged;
- **clearly distinct %**, against the Directions lever.

Usable and mean fit stay `pending` until every item is scored; distinctness is judged once every Generation the page asks about is answered.

### Baselines

- **Nearest-neighbour**, for new Prompts: the factory Patch whose curated Prompt is nearest to the Prompt by text embedding (cosine similarity). The embedding is used only in the evaluation and never ships. Its output is mixed into the blind listening.
  - The embedding is any OpenAI-compatible `/embeddings` endpoint: `text-embedding-3-small` at OpenAI by default (`OPENAI_API_KEY`), or `--embed-url` and `--embed-model` for another server, a local one included (`OTOMANCER_ENDPOINT_API_KEY`). The model must be multilingual: the Prompt set has seven languages and the factory Prompts are English.
  - The baseline is made from whatever factory Patches have a curated Prompt. With **fewer than 24** (the [factory set](factory-patches.md#the-set)) there is **no verdict** on mean fit, and the report says how many there were; with none there is no baseline sound and no embedding call.
- **Keyword**, for Refinements: a small rule table (`eval/src/baseline.ts`, e.g. darker → half the `filter.cutoff` and a lower tilt) applied to the starting Patch. An instruction no rule knows ("more squirrels") gives the starting Patch unchanged. Also mixed into the blind listening.
- **CLAP is not used in v1.** It would add a Python dependency and a model, and as a smoke test it tells little that the render checks do not.

### Blind matching test (Reference image)

Decides whether a sound made from an image really depends on it ([Reference image, Release bar](reference-image.md#release-bar)). It is the release bar of the Reference image; images do not ship without it. It costs money and needs the owner's key and ears, so it is run by hand, like the rest of the evaluation.

- **Images**: 12 in `eval/images/`, varied in subject (sea, aurora, waterfall, fog, ice, dune, rust, fire, flower, snow forest, volcanic ash, neon), none with an identifiable person. `images.json` gives each one's source page, author and licence. All are CC0 1.0, checked on each file's own Wikimedia Commons page. The files are the 1280 px versions Commons serves.
- **Run**: for each image, alone and with no Prompt, 2 Variations on the default model: the faithful one (Direction 1) and one other, spread over Directions 2, 3 and 4 (4 images each). That is 24 sounds and 24 calls, with the usual automatic retry and fallback. The image is prepared as the app does, by running the production `web/src/image/prepare.ts` in Chromium (Playwright), so the harness never has its own copy of the preparation: it makes the same 768 px JPEG.
- **Listening**: for each sound the page offers its image and three others, shuffled, as four pictures. It never shows the name, Macro names, Image reading or Explanation, and the audio and image files have random names. Sounds and choices are shuffled. It is the same page as [Blind listening](#blind-listening): a folder made by `prepare` opens in matching mode.
- **Bars**: success after retry at least 90 % of the 24 Variations (reported by the run), and a matching score of at least **12 of 24** (chance gives 25 %: 6 of 24). Below it images do not ship; the first thing to try is 1024 px, which is `MAX_LONG_SIDE` in `web/src/image/prepare.ts` (the harness follows the production module). A score is judged only when all 24 sounds were made and heard.

#### Running it

1. `pnpm build:native`, `pnpm build:wasm`.
2. `OPENAI_API_KEY=… pnpm eval:match run --provider openai` (or `--provider anthropic`, `gemini`; `--only sea-wave,aurora` for a partial check; `--price in,cached,out` for the cost). It writes `eval/runs/<date>_<model>_matching/` with `run.json`, `records.json`, `results.json`, `patches/`, `metrics.json`, `report.md` and the gitignored `renders/`.
3. `pnpm eval:match prepare eval/runs/<date>_<model>_matching`, open `eval/listen/index.html` in a browser and choose that run's `listen` folder. For each of the 24 sounds, pick the image. **Export scores** is enabled when all are picked.
4. `pnpm eval:match scores eval/runs/<date>_<model>_matching <downloaded listening.json>` puts the score and the verdict in the run's `report.md`. `matching-key.json` and `listening.json` are committed with the run.

#### Result

Generated on 2026-12-23 (listener: the owner). Run: `eval/runs/2026-12-23_gpt-6.2-sol_matching/` (`gpt-6.2-sol`, effort low, image contract `i1-49743d42`, 768 px).

- Run: 24 of 24 sounds generated.
- Success after retry (needs at least 90 %): 100 % (24 of 24, no automatic retry), **pass**.
- Matching score (needs at least 12 of 24): **17 of 24** (71 %; chance gives 6), **pass**. Faithful Variation 11 of 12, the others 6 of 12.
- Verdict: **pass**.

This is the second listening session on these sounds. The first (9 of 24) is set aside because the listener had not understood the task. Between the two, which image each numbered sound came from had been shown to the listener, who states that they did not consult it and that the second session counts as blind.

### Language rule

- `name`, Macro names and Explanation are checked automatically:
  - a language identifier (e.g. `cld3` or `franc`) on the Explanation;
  - a script check (kana/kanji, han) for ja and zh on `name` and Macro names.
- Pass: **≥ 95 % per language** on the default model.
- On failure, the rule in [Factory Patches, Few-shot set](factory-patches.md#few-shot-set) applies: one few-shot example moves to another language, and `contractVersion` is bumped.

### Model bar

A model is judged on a full run of the Prompt set.

**Default** (all must hold):

- success after retry **≥ 98 %**;
- loudness in window **≥ 90 %**, after the level correction;
- language **≥ 95 %** per language;
- usable **≥ 60 %**, and mean fit **≥ the nearest-neighbour baseline + 0.5**;
- median latency per Variation **≤ 20 s**.

**Selectable**: success after retry **≥ 90 %**, also when reached through the unconstrained fallback. The other metrics are reported, not required.

In the app, Settings lists the **curated models**, those that passed at least the selectable bar, per provider. Any other model id can still be typed (needed for OpenAI-compatible servers and new models) and is labelled "untested".

### Contract levers

The open levers of the [Generation contract](generation-contract.md) are judged like this:

- **Leading "design intent" field**: A/B on the default model, with two candidate `contractVersion`s on the same Prompt set. It enters the contract if usable rises by **≥ 10 points** or mean fit by **≥ 0.3**, at a median latency cost of **≤ +2 s**. Otherwise v1 ships without it.
- **Directions**:
  - automatic distinctness: the mean distance between Variations of one Generation in normalized space (the mean absolute difference over normalized `float` parameters, plus the fraction of differing enum values), compared with the noise floor (the distance between Variation 1 and a repeat of it);
  - listening: "clearly distinct" on **≥ 80 %** of Generations.
  - A direction that does not clear the noise floor is replaced, with a `contractVersion` bump.
- **Runaway abort at 64 whitespace characters**: across all runs, zero aborts on output that would have been valid, and every real runaway caught before the 4k-token cap.
- **One automatic retry**: it stays if the model reaches the success bar with it. A model that needs a second retry to get there is not a default.
- **Schema-rejection fallback**: the Prompt set runs in forced unconstrained mode on each provider's default model and must reach **≥ 90 %** success after retry.
- **Mid-tier vs cheap**: a provider's default stays mid-tier unless its cheap tier passes the whole default bar **and** is within **5 points** of the mid-tier on usable. In that case the cheap tier becomes the default.
- **Refinement**: the restore count (undeclared Macro or Pattern changes) is reported per model, and the keyword baseline is the listening reference for Refinement Prompts.

### When evaluation runs

1. **Run 0 — the factory batch** (20 slots × 4 Variations with the final contract, [Factory Patches, Production](factory-patches.md#production)). Its Generation records are kept, with automatic metrics only: choosing the factory Patches by ear is already the listening.
2. **Every new `contractVersion`**: a full run on each provider's default model, with automatic metrics. Blind listening is added when the change aims at quality.
3. **Before each release**: a full run with blind listening on every curated model.

Indicative cost: about $5–10 per mid-tier model per full run (the first release run cost about $3.6 for `gpt-6.2-sol`).

#### Release evaluation, v1 (ticket 34)

`eval/runs/2026-12-20_gpt-6.2-sol/` (constrained, with blind listening by the project owner) and `eval/runs/2026-12-20_gpt-6.2-sol_unconstrained/` (the schema-rejection fallback, no bar verdict). `promptSetVersion` 1, `contractVersion` c1-e7a4fab0.

- **Default bar: every criterion passes.** Success after retry 100 % (192/192); loudness in the window 93.2 % after the level correction (51.6 % without it); language 100 % in each of the seven languages; usable **61.4 %** (108/176); mean fit 3.34 against 2.50 for the nearest-neighbour baseline (+0.84, 38 Generations); median latency 11.2 s.
- **Levers**: Directions clear the noise floor (0.60 against 0.33) and 90.9 % (40/44) of Generations are clearly distinct by ear (needs ≥ 80 %); the schema-rejection fallback reaches 100 % (192/192); Refinement restores 0 of 24; Refinements fit 3.38 against 3.17 for the keyword baseline (reported, not judged); no runaway aborts.
- **Not judged**: the leading "design intent" field and mid-tier vs cheap (each needs more runs).
- **Decision**: `gpt-6.2-sol` stays the OpenAI default and is curated; no contract change. Usable passes by 1.4 points on one listener, so a new `contractVersion` that aims at quality must show it did not lose ground.
- **Anthropic and Gemini** were not run (no credentials; left to the community, ticket 23). Their defaults stay as the pre-selected ids and ship **untested**: `CURATED_MODELS` in `web/src/providers/models.ts` lists only OpenAI's default.

## DSP core and app

### Native ↔ WASM parity

- The same core renders the same Patch, the same event script and the same seed natively and as WASM (run in Node, not in the worklet).
- **Tolerance, not bit-exactness**: `sinf`/`expf` differ between glibc and Emscripten. The residual must be **≤ −80 dB** relative to the signal.
- No `-ffast-math` on any target.
- Runs in CI on every factory Patch.

### Render tool

- `pnpm render <patch.json | init> [options]` renders a Patch (JSON, omitted keys take their defaults) through the native core and prints a JSON report: integrated loudness (BS.1770, LUFS), true peak (dBTP, 4x oversampling), non-silent (≥ −60 LUFS), non-finite sample count. `--out x.wav` writes a 32-bit float stereo WAV, `--check` exits 1 on a failed check, `--expect-lufs X --tolerance LU` adds the loudness window.
- The signal is the standard loudness test signal of [Factory Patches, Loudness reference](factory-patches.md#loudness-reference) by default, or an event script (`--script`, format in `core/tools/render/event_script.h`), at `--sample-rate` and `--seed`. The tail runs to −90 dBFS or 6 s after the last event.
- The native executable is `build/core/llm_render` (`pnpm build:native`); it takes the Patch as the core's flat binary blob, and `scripts/render.ts` converts from JSON with the schema package.
- `pnpm check:renders` and `pnpm check:parity` run over Init, the fixtures in `core/tests/patches/` and every Patch in `content/factory/`, so the factory set is covered as soon as it exists. Both run at 48 kHz and at 192 kHz (parity also on Init at 44.1, 96 and 176.4 kHz); the loudness window is the 48 kHz calibration and is checked at 192 kHz too, because the core's noise level does not depend on the rate (the noise gain carries a factor sqrt(rate / 48 kHz), exactly 1 at 48 kHz; `core/tests/render_test.cpp` pins a noise-only Patch within 0.3 LU from 44.1 to 192 kHz). The exception, per Patch and listed in `scripts/check-renders.ts`, is `midnight-chandelier` and `sporelight-planet`: their 48 kHz loudness includes FM aliasing (about 7.7 LU and 2.8 LU louder than an alias-free reference, so they read -23.38 and -20.33 LUFS at 192 kHz), and at 192 kHz they get non-silence, finite samples and no clipping only. FM oversampling is deliberately not done (it would cost the Daisy and change every FM Patch); midnight-chandelier still moves 2.4 LU between 192 and 384 kHz.
- **The Plugin** (`plugin/`, `pnpm build:plugin` then `pnpm test:plugin`; CI runs it on Linux, Windows and macOS, and `pnpm package:plugin` packs the per-OS archive, see [Release checklist](release.md)): `plugin/tests/plugin_test.cpp` drives the Plugin through its CLAP entry points with a test host in the same process (notes and MIDI sound at their frame, bend, mod wheel and sustain against the core, output independent of the host block size from 1 to 8192 frames, sample rates 44.1 to 192 kHz, no allocation while processing, a Pattern following the host tempo and never started by the transport, instances that share no state; the six host parameters: permanent ids, Macros against the core's own render, volume, CC 16-20 and the gesture and value events sent to the host, Morph position ignored unless engaged, Macro names where the host can rename; project state: a saved and reloaded instance renders the same, keeps the JSON byte for byte, restores before activation and across re-activation, refuses every damaged prefix and bad field, ignores appended bytes, loads while processing without allocating; none of it allocates); the Factory Patch presets (the discovery provider's one location and 25 presets with English names, loading one sets Patch A, its Macro names and positions and keeps Patch B, Morph and the volume, refusals, the same sound as the state loaded as a project, no allocation) with `scripts/test/plugin-presets.test.ts` for the generator; `plugin_vst3_identity` pins the VST3 class UID. The window ([Plugin window](plugin-window.md)): `plugin_window_test` drives the UI bridge through the entry points (state on opening, notes through the audio thread, a Macro move as one host gesture ended by the release, automation and presets reaching the window once and never echoed, what the window held released on closing, damaged lines ignored, no allocation draining the queue); `plugin_gui_test` opens the real helper process and webview in an X window on Xvfb (or a nested Xephyr), and checks, with real pointer events (XTest), that the page paints from the embedded assets, a click on the on-screen keyboard sounds, a knob drag, starting at the knob's centre where the needle stands, is one host gesture (the clicks land where the page says its controls are, by `data-testid`, through a hook that exists only in the test build of the helper's webview module (`OTOMANCER_GUI_TEST_HOOK`, on with `OTOMANCER_GUI_TEST`): no pixel constants, see [Plugin window](plugin-window.md)); `plugin_no_gui_hook` that the shipped module, helper, `.clap` and `.vst3` carry none of it (the test build's module is the control of the search), automation and a preset chosen in the host show at once without being written back, closing and reopening the window loses nothing, the keys reach the host's window except while a text field has focus, a resize of that window is followed and remembered, and without a loadable `libwebkit2gtk-4.1` a message replaces the page while the Plugin plays (exit code 77, skipped, with no X server to be had); `plugin_library_test` the Library on disk (plain files, safe names, damaged files, another instance, a file dropped in, another process, the export), `plugin_window_test` also the Library requests and Morph (the Morph in the state, Capture on the audio thread, with the host not processing and without allocating), `web/test/plugin-library.test.ts` the Library's storage over a fake instance, `web/test/plugin-engine-host.test.ts` tests the TypeScript side over a fake bridge, `web/test/vertical-drag.test.ts` the knob drag, `web/test/plugin-keyboard.test.ts` when the page asks for the keyboard, `web/e2e/plugin.spec.ts` the built page in Chromium (no computer keys, the keyboard request, the minimum width), `plugin_window_test` also the minimum and remembered size, `plugin_no_webkit_*` that neither the Plugin nor the helper links WebKitGTK, `scripts/test/plugin-ui-assets.test.ts` the embedding of the page. `scripts/check-plugin-parity.ts` plays every Patch of the render checks through the Plugin and compares it with the core's own render of the same signal (at most 1e-6 apart, bit-exact in practice), at 48 and 192 kHz and four host block sizes. `scripts/check-plugin.sh` runs clap-validator on the `.clap` and pluginval (strictness 10; its editor tests only where Xvfb, or Xephyr and a display, exist) on the `.vst3`; pluginval does not check CLAP. clap-validator is built from a pinned commit in CI (`cargo install`, cached) and must be on the `PATH` locally; pluginval is fetched pinned and checked against its SHA-256, per OS. Playing a clip in Reaper or Bitwig is a manual check.
  - `plugin_gui_generation_test` ([Plugin window, Generation](plugin-window.md#generation)): the real helper and webview against a stand-in endpoint on 127.0.0.1: a Generation, a Refinement, a window closed during one, and a Reference image chosen in GTK's own file dialog (prepared in WebKitGTK from a photo with EXIF orientation and GPS; the call, the record and its thumbnail, a second instance, an interrupted image turn), with paste and a drag from another X client shown not to work (`FileOffer` in `gui_support.h`).
  - `plugin_webview2_image_test` ([Plugin window, Images on Windows](plugin-window.md#images-on-windows)): Windows only, in CI on windows-2022 (skipped, code 77, elsewhere and on a developer's machine unless `OTOMANCER_IMAGE_TEST=1`, because it writes to the real Credential Manager under a test name and empties the clipboard; CI sets `OTOMANCER_REQUIRE_WEBVIEW2`, so there it fails rather than skips). The real WebView2 hosts the page; `webview2_image_driver.mjs` (node) drives it over the DevTools port: Windows' own file dialog, the preparation, the request, the Library record, the thread's thumbnail, HEIC, paste, and a synthetic dragover. `evidence.json` and screenshots go to `OTOMANCER_EVIDENCE_DIR` (the CI artifact `webview2-image-evidence`).
  - `plugin_macos_image_test` ([Plugin window, Images on macOS](plugin-window.md#images-on-macos)): macOS only, in CI on macos-15 arm64 (skipped, code 77, only where there is no window server and `OTOMANCER_REQUIRE_MACOS_WINDOW` is not set, which CI sets; the clipboard is touched only in CI or with `OTOMANCER_IMAGE_TEST=1`, and emptied at the end). The real helper and its WKWebView panel over a window of the test's own, a stand-in endpoint on loopback, clicks and keys made as events of the helper's own process by the test build's hook (`.cmd` file): a text Generation, the open panel (above the host's window, key, open for longer than the hang limit, Cancel, the activation back to the host), the preparation, the request, the record and the thread's thumbnail, the JPEG's Exif and Photoshop blocks read tag by tag, HEIC (one made by `sips`), Cmd+V with text and with an image, and a synthetic drag. The file is given to the page as the panel's answer (the panel is a process of the system's). `macos-image-evidence.txt` is in the artifact `macos-window-evidence`.
  - `plugin_macos_main_thread_timer_test` (macOS only, no window server needed): the Plugin's own timer for a host with no timer support, through the `MainThreadTimer` seam on the main run loop ([The timer](plugin-window.md#the-timer)). `plugin_macos_window_test` below also opens the window with a host that offers none.
  - macOS ([Plugin window, macOS](plugin-window.md#macos)): `plugin_macos_window_test` (macOS only; skipped, code 77, only where there is no window server and `OTOMANCER_REQUIRE_MACOS_WINDOW` is not set, which CI sets): a Plugin host in the test's own process (an `NSWindow`, never activated) opens the window and the helper's panel goes over it; read from the test build's helper (`OTOMANCER_GUI_TEST_HOOK`, which nothing that ships has: `plugin_no_gui_hook`), with no click and no key: the page mounted, WebKit counts it visible and draws frames, the system's capture of the panel shows many colours, not one (and a control window of two colours reads as two), the panel is not key, it is above the host window at its level and under a window of the host put in front of it, put back above it when the host window is brought to the front, follows the host's view when it is resized with no `set_size`, hides and shows with `hide`/`show` and with the host window leaving the screen, ends its helper with the window, and does all that again eight times in a row. `plugin_helper_channel_test` (Linux and macOS: stand-in helper scripts), `plugin_panel_protocol_test` and `plugin_ui_log_test` (every OS), `plugin_macos_signature` and `plugin_no_webkit_*` (macOS). `scripts/check-macos-binaries.sh` (arm64 only, minimum macOS 12.0, bundle identifiers) and `scripts/check-macos-signature.sh` (`codesign --verify --deep --strict`, with a negative control, on the built bundles and on the extracted archive) run in CI; `scripts/check-plugin.sh` runs pluginval's editor tests on macOS and fails unless the Plugin's log shows the helper started, placed its panel and showed it, not key. The evidence (the helper's account of the panel and the page, the log, the seconds to paint) is the CI artifact `macos-window-evidence`.
- `--ffast-math` is refused by `core/CMakeLists.txt` at configure time, and `scripts/check-no-fast-math.sh` inspects the compile commands of the native and WASM builds.

### Daisy Seed3 acceptance figures

- Measured with a minimal **benchmark firmware**: the core plus a fixed note script, cycles counted with `DWT->CYCCNT`. It is a test tool, not the hardware build, which stays out of v1.
- Acceptance:
  - **8 voices plus effects ≤ 70 %** of the cycle budget (~10k cycles per sample at 48 kHz), on the heaviest factory Patch;
  - **wavetable generation at boot ≤ 3 s** on the Daisy.
- Measured once the core is complete and again before each release, outside CI.
- **No board yet.** v1 ships as the web app only (decision recorded in ticket 35); the figures stay "to be measured" and the benchmark (ticket 32) is a post-release item. No document claims hardware portability beyond what was measured, which is nothing.

### Boot time in the browser

- Wavetable generation inside `init(sampleRate)` must take **≤ 500 ms** in the worklet (Chromium, mid-range machine).
- The worklet logs the time of `init` (`[otomancer] core init (wavetable generation included): N ms`). Measured with the 32 procedural tables: about 135 ms when the WASM core runs in Node (V8, the same engine as Chromium), and about 320 ms for the unoptimized native test build.
- If it is slower, the fallback from [Application architecture, Engine startup](architecture.md#engine-startup) applies: precomputed tables shipped as an asset.

### Pattern

- The core exposes, for tests only, an **event trace** (sample, note, velocity, gate) and accepts a seed ([Patch schema, Pattern](patch-schema.md#pattern)).
- **Golden files** in `core/tests/golden/` compare the trace, not the audio:
  - one per mode: arp (each order, including random), sequence (with `probability`), drone;
  - tempo override;
  - Latch.

### Morph and Capture

- **Effective values**: sweep the Morph position from 0 to 1 in steps of 1/1000.
  - Every continuous `float` changes by at most ε per step.
  - int/enum/bool values and the whole Pattern switch only at 0.5.
  - Differing mod routings fade through zero.
- **Audio**: at positions 0.25, 0.5 and 0.75, the render of the Capture matches the live render at that position within **−60 dB** residual. This allows for the accepted small per-side clamping differences ([Patch schema, Morph](patch-schema.md#morph)).
- Run on pairs of factory Patches, in CI. Until the factory batch is bundled the pairs are Init, the bundled factory Patches and the Patches of the native render checks (`web/test/morph-capture.test.ts`). The live render sets its position with the core's immediate setter, so that free-running LFOs have the same history as in the Capture (a glide would shift their phase).
- The sweep and the blend rules are native C++ tests (`core/tests/morph_test.cpp`).

### Continuous integration

**GitHub Actions**, on every push:

- schema codegen, and a check that `docs/patch-schema.md` matches the definition;
- native C++ unit tests, including the Pattern golden files and the Morph and Capture tests;
- the WASM build and the native ↔ WASM parity test;
- the evaluation harness tests (`pnpm test:eval`): a scripted provider and a local server, no key, with the native render tool; and the listening page in Chromium on a throwaway run (`pnpm test:listen`);
- TS unit tests:
  - `validation`: both rule sets, LLM path and import path;
  - `input`: pickup, the hold state machine (key, sustain pedal, Latch, Panic, focus-loss release), the code-to-note mapping;
  - `library`: lazy migrations on read, rejection of a newer `schemaVersion`, lossless share-URL and export round-trips, the dedupe hash;
  - cross-module (`library`, `llm`): no API key reaches a Library backup, a single-sound export, a share link or a Generation record ([API keys and privacy v1](privacy.md#tests));
- render checks on every factory Patch: no NaN, non-silent, no clipping, −18 LUFS ± 1;
- an E2E smoke test in headless Chromium (Playwright):
  - the app starts;
  - the engine reaches `ready`;
  - a note produces non-silent output;
  - a Generation with a mock adapter completes and loads. The shipped bundle has no mock switch, so the provider endpoint is answered at the network seam (a scripted Server-Sent Events stream), with the held note still sounding while the call is in flight.

  The smoke test runs with the production CSP enforced, and any CSP violation fails it ([API keys and privacy v1](privacy.md#site-hardening)).
- localization checks ([Localization v1](localization.md#producing-and-checking-translations)): `@inlang/cli check` on UI strings and parameter meanings, a script on the factory overlays; the smoke test also runs in `de` and `ja` and fails on text overflowing its control, and switches the UI language once while a note sounds.

**Not in CI**: every LLM evaluation. These runs cost money and need keys. They are run by hand, and their reports are committed.
