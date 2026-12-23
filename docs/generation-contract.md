# Generation contract — v1 (draft)

Status: decided in *Generation contract*. Builds on [Patch schema v1](patch-schema.md), [Application architecture v1](architecture.md) and [UI v1](ui.md). Measured facts come from *Structured-output spike with the real Patch schema* (OpenAI only so far).

## Overview

- A **Generation** is started from the Generate-mode composer or from the Perform-mode Prompt sheet. It is either `new` (a Prompt) or `refinement` (an instruction applied to the current Patch).
- The user picks **1–4 Variations** for both kinds. Each Variation is **one independent structured-output call**, and the calls run in parallel.
- Each call returns a whole Patch in the **LLM-facing shape**, plus a `name` and an **Explanation**. The app maps it to the Patch JSON, runs it through `validation`, and records it in the Generation.
- The current Patch is untouched until a Variation completes. Audio keeps playing throughout, because calls run on the main thread with async `fetch`.

## LLM-facing shape

The LLM-facing shape is a **derived view** of the Patch, generated from `schema/` together with its inverse mapping. It may differ from the Patch JSON. The Patch JSON and `schemaVersion: 1` are unchanged.

- **Two shapes.** The generator emits both, and each adapter declares the one it needs:
  - `arrays` is the Patch JSON layout, for providers that enforce array lengths (OpenAI);
  - `fixed` uses `mod0…mod5` and `macro0…macro3` keys, for providers that cannot enforce `minItems` > 1 (Anthropic). Only `targets`, `chord` and `steps` stay arrays.
- **No Macro `value`.** The app writes 0 on a fresh Generation and keeps the user's positions on Refinement.
- **Nullable `pattern`.** The LLM-facing `pattern` is nullable: `null` means `mode: off`, and the mapping expands it to the default minimal Pattern (one default step, `chord: [0]`). The LLM-facing `pattern.mode` enum is therefore `arp | sequence | drone`, with no `off`, and its description reads "`pattern` is null unless the Prompt implies motion, rhythm or a drone". There is exactly one way to say off. This removes the spot where the spike's whitespace runaway happened.
- **Field order.** Fields are in schema order: `engine` → `tempo` → `macros` → `pattern` → `name` → `explanation`. Keys stream in this order, which the progress display relies on.
- **Refinement fields.** A Refinement output starts with two booleans, `changesMacros` and `changesPattern` (see [Refinement](#refinement)).
- **Descriptions.** Every field carries the schema's one-line meaning plus its unit as `description`.

A short leading "design intent" field (a 2–3 sentence plan written before the values) is **not** in v1. It is a candidate, judged by an A/B run ([Test and evaluation strategy, Contract levers](testing.md#contract-levers)).

## Request composition

Each call has a stable, cacheable prefix and a small variable part.

1. **System prompt** (cached):
   - the role;
   - the engine at a glance;
   - guidance for Macros: names from the Prompt's imagery, 0–8 relative targets on `float` parameters;
   - guidance for the Pattern: `null` unless the Prompt implies motion, rhythm or a drone;
   - the Refinement rules;
   - the language rule (see [Language](#language)).
2. **Few-shot examples** (cached): a **fixed** set of about 4 (Prompt → LLM-facing JSON) pairs, one per sound family (pads/textures, bass/lead, plucked/percussive, FX), within a prefix budget of about 6–8k tokens. The set is 4 factory Patches with verbatim Prompts, always in English whatever the UI language ([Factory Patches, Few-shot set](factory-patches.md#few-shot-set)). Examples are not retrieved per Prompt, because retrieval would break the cache and needs an index.
3. **User message** (variable):
   - the Prompt or the Refinement instruction;
   - the Variation's **direction**;
   - for a Refinement, the current Patch in the LLM-facing shape and the text chain (see [Refinement](#refinement));
   - for a Generation with a **Reference image**, the image instructions, and the image itself as a block of the final user message ([Reference image](reference-image.md#generation)). The Prompt line is left out when there is none. An image request has its own schema (`imageReading` first) and cache key suffix; a request without an image is byte-identical to one made before images existed, and a Refinement never sends one.

The schema itself goes into the provider's structured-output field, which the adapter translates.

`contractVersion` identifies one combination of system prompt, few-shot set and direction list. It changes whenever any of them changes. It is derived: `c1-` and an 8-digit fingerprint of those three (`web/src/llm/compose.ts`), so it cannot be forgotten. `imageContractVersion` (`i1-` and a fingerprint of the image instructions and the description of `imageReading`) does the same for an image request, and is recorded only for image Generations.

## Variations

- **Parallel calls.** n = 1–4 parallel calls share the cached prefix. The wall-clock time is about that of one call, and one failure does not sink the others.
- **Directions.** Diversity comes from the instruction, not from sampling: recent Anthropic models reject `temperature`/`top_p`/`top_k`, so sampling cannot be relied on across providers.
  - Variation 1 is always **faithful**: the most literal reading of the Prompt.
  - Variations 2–n each get a distinct axis from a fixed list (timbre source, movement, space, register), told to interpret the Prompt clearly differently along that axis.
  - The list belongs to `contractVersion`.
- **Order and loading.** Cards keep direction order 1…n whatever the arrival order. The **first Variation to complete** is loaded, unless the user has already picked another card since starting the Generation.
- **Undo and history.** Applying a Generation is one undo step, and switching between its Variations adds none. Every successful Variation is kept as Library history.

## Refinement

- **Applies to any Patch.** That includes a Generation's Variation, a factory Patch, a captured Patch, a hand-edited Patch or an imported one.
- **Input.**
  - **Patch whose Library entry has a Prompt or an Image reading in its provenance** (a Variation, a factory Patch, a saved edit, or an imported Patch that carried one): the current Patch, the instruction, and the **text chain** that produced it: the original Prompt plus earlier Refinement instructions, as text only, without intermediate Patches. The chain is read from the refined Library entry's provenance, a snapshot taken when the entry was created ([Library](library.md#origins-and-provenance)); it is not rebuilt by walking Generations.
  - **Patch with no Prompt** (a captured Patch, an unsaved hand edit, an import without provenance): the Patch and its `name` only. A captured Patch's parents' Prompts are **not** sent.
  - **Name sent**: the Library entry's label name (after any rename), not the stored `patch.name`.
  - **Factory Patches** send the name, Macro names and Prompt the user sees, in the UI language ([Factory Patches, Localization](factory-patches.md#localization-of-factory-text)).
- **Output.** A full Patch in the LLM-facing shape, with the same validation and range enforcement as a new Generation. It is not a diff.
- **Keeping Macros and Pattern.** The instruction says to keep Macro names, Macro targets and the Pattern unless the request is about them. The LLM declares `changesMacros` / `changesPattern`. The app **restores** any part that changed without being declared, and notes the restore in the validation report. Macro positions are always carried over from the live Patch.
- **What the UI shows.** The changed parameters (before → after), computed by the app.
- **In the code.** `composeRequest` takes a `refinement` (the Patch as sent, the label name and the optional chain) and then uses the Refinement schema (`llmJsonSchema(def, shape, { refinement: true })`) and a user message that starts "Refine the current Patch". The few-shot answers carry `changesMacros: true, changesPattern: true`, so they match that schema. The Patch is sent in the LLM-facing shape without `explanation` and without Macro positions. `restoreUndeclared` (`web/src/llm/refine.ts`) runs before validation: it copies the live Macro positions, and restores undeclared Macros and Pattern (two `off` Patterns count as equal), noting each as a `restored` entry (`macros` or `pattern`) in the validation report. A Variation's Provenance is the Prompt (when the source had one), the chain with this instruction appended, and a link to the refined entry. The record's `source` omits the entry id for an unsaved edit.

## Language

- The Patch `name`, the Macro names and the Explanation follow the language of the Prompt. For a Refinement they follow the language of the instruction.
- With no Prompt (e.g. refining a factory Patch with an instruction), the language of the instruction applies.
- With a Reference image and no Prompt, the `name`, the Macro names, the Explanation and the Image reading are written in the **UI language**, which the image instructions name.
- Keys and enum values are always the schema's.

## Validation and repair

Every returned Patch is mapped to the Patch JSON and goes through the shared generated `validation` module. The rules differ by path:

| problem | LLM path | import / share URL / factory ([Library](library.md#export-and-import)) |
|---|---|---|
| value out of range | clamp, report | clamp, report |
| array over its maximum length | truncate, report | reject |
| duplicate `chord` interval, duplicate Macro target | **drop the duplicate (keep the first), report** | reject |
| undeclared Macro/Pattern change (Refinement) | restore, report | — |
| invalid JSON, missing key, unknown key, invalid enum | abort the Variation → retry | reject |
| loudness outside −18 LUFS ± 6 on the standard test signal | `voice.level` is moved towards −18 LUFS, report (see below) | — |

**Level correction.** After the Patch is validated, the app renders it with the standard loudness test signal ([Factory Patches, Loudness reference](factory-patches.md#loudness-reference)) and measures it. If it is outside −18 LUFS ± 6, `voice.level` is set to bring it to −18 (within the parameter's range, and raising no further than keeps the true peak at −1 dBTP) and the report gets one `levelled` entry with the loudness before and after. It applies to every Variation of a Generation and to a Refinement's result, not to a Patch the user loads, edits or imports. If the measurement fails or takes too long the Variation is shown as it is. [Test and evaluation strategy, Loudness window](testing.md#loudness-window-where-it-is-enforced) has the measurement and its budget.

The **validation report** lists every clamped, truncated, deduplicated, restored or levelled value. The Variation card shows it ("3 values corrected"), and it is stored with the Variation.

## Failure handling

Each Variation call has these limits:

- **Output cap**: `max_output_tokens` ≈ 4,000. A healthy Patch is ≤ ~1,500 tokens.
- **Runaway abort**: the call is aborted when the stream shows more than ~64 consecutive whitespace characters outside a JSON string.
- **Time limits**: 15 s with no first token, 60 s in total. A token the model spends before the answer counts: a provider's sign that it has started (an `activity` event, for example a thinking block or a reasoning step opening) satisfies the first limit, and only the total one bounds the thinking.
- **Cancel**: always available. It aborts every pending call of the Generation.

Failure classes:

- **Retried once automatically**: invalid JSON, runaway, `max_tokens` reached, refusal (`stop_reason: refusal` or the provider's equivalent), timeout, network error, rate limit (after the provider's retry-after).
- **Not retried**: an auth error, which says "key rejected" and links to Settings; a rejected schema, which triggers the [fallback](#schema-rejection-fallback); `image_rejected`, a model that does not take the Reference image. It is matched before the schema, so it never triggers the fallback or marks the model as unconstrained. The card says so and offers to change the model or, when there is a Prompt, to generate from the text alone. The image is never dropped silently ([Reference image](reference-image.md#models-that-take-no-image)).

The rate-limit wait is the provider's retry-after, 1 s when it gives none, capped at 30 s. A failed card is run again alone with **Retry**, which is not counted as an automatic retry. `retries` in the record is the automatic retries used (0 or 1).

After the automatic retry, a failed Variation's card shows its failure class and **Retry**. A Generation with some failed Variations still shows and applies the successful ones. If every Variation fails, nothing changes: the current Patch stays, and the turn shows Retry.

## Streaming and progress

- **Parsing.** Adapters stream raw JSON text. A shared incremental parser counts values as they close.
- **Progress per card.** A bar shows "engine n/83". After it, staged labels follow: Macros → Pattern → Explanation. Variable-length arrays have no fixed denominator, so they are not counted.
- **Nothing partial is applied.** A Variation becomes playable only when it is complete and validated.

## Generation record

What the app records for each Generation. Storage and retention: [Library](library.md#generation-records). The record is an archive. Each `ok` Variation's Patch lives in its own Library entry, together with a provenance snapshot (Prompt, chain, Explanation, model), and the record holds that entry's id.

| field | content |
|---|---|
| `id`, `createdAt` | identity, date |
| `kind` | `new` \| `refinement` |
| `text` | the Prompt (`new`) or the instruction (`refinement`) |
| `source` | `refinement` only: the Library entry refined, and its parent Generation if it has one |
| `provider`, `model`, `effort` | as used |
| `schemaVersion`, `contractVersion` | as used |
| `variations[]` | per Variation: `direction`; `outcome` (`ok` with the id of the Library entry holding the Patch, or `failed` with its failure class); `explanation`; `validationReport`; `changesMacros`/`changesPattern` (Refinement); `usage` (input, cached input and output tokens); `latencyMs`; `retries`; `costEstimate` |
| `imageContractVersion`, `thumbnail` | image Generations only: the fingerprint, and one JPEG (base64, long side 256 px) for the whole record, not per Variation. `text` is empty for an image alone |

Not recorded: the raw model output, the system prompt text (`contractVersion` identifies it), and the API key.

## Provider adapters

Adapters live in the `llm` module and are thin:

- **What an adapter does.**
  - HTTP and auth (including Anthropic's documented browser-direct header);
  - translating the generated schema into the provider's dialect;
  - the provider's streaming protocol;
  - placing prompt-cache markers;
  - mapping stop reasons and errors.
- **Capabilities.** Each adapter declares its shape (`fixed` or `arrays`), whether ranges are enforced, whether it takes a Reference image (`images`; all four do), whether caching is available, how effort is controlled, and whether constrained output is available for the chosen model (every adapter says yes for every model today; where it is not, the call starts in unconstrained mode).
- **Interface (sketch).** `generate(request, signal)` returns an async stream of events:
  - `text` events carry JSON deltas;
  - `activity` events say that the model has started on something that is not the answer (thinking);
  - one final `done` event carries `stopReason` (`end` | `max_tokens` | `refusal`) and `usage`.

  Errors are typed: `auth`, `rate_limit`, `network` (including CORS), `schema_rejected`, `image_rejected`, `timeout`.
- **Shared code above adapters.** Request composition, Variation fan-out (`llm/fanOut.ts`, also used by the evaluation harness), incremental parsing and progress, runaway detection, timeouts and retries, mapping to the Patch shape, validation, and the Generation record.
- **OpenAI specifics.** The OpenAI adapter uses the Responses API (`POST {baseUrl}/responses`) with `text.format` `json_schema` and `strict: true`, `reasoning.effort`, `max_output_tokens`, `store: false` and a `prompt_cache_key`. The stable prefix (system prompt, then the few-shot pairs as user/assistant turns) comes first and the variable user message last. It takes the `arrays` shape.
- **Anthropic specifics.** The Anthropic adapter uses the Messages API (`POST {baseUrl}/messages`, `anthropic-version: 2026-10-21`, `anthropic-dangerous-direct-browser-access`) with `output_config.format`, not a forced tool call, which recent models reject. It sends no sampling parameters and no `thinking` field; effort is `output_config.effort`. It takes the `fixed` shape and translates the dialect: `minimum`, `maximum`, `maxLength`, `maxItems` and the other unsupported constraints are dropped and appended to the field's `description`, and `minItems` above 1 is lowered to 1. Cache markers close the system prompt and the few-shot pairs. `model_context_window_exceeded` counts as `max_tokens`. A 401 (or 403) saying that the organization does not allow CORS requests is a `network` error, not a rejected key.
- **Gemini specifics.** The Gemini adapter uses the Interactions API (`POST {baseUrl}/interactions`) with `response_format` (`mime_type: application/json` and the schema as is), `generation_config` (`max_output_tokens`, `thinking_level`) and `store: false`; the few-shot pairs are `user_input` / `model_output` steps and caching is implicit. It takes the `arrays` shape, since Gemini enforces array lengths and ranges. It sends no `Api-Revision` header, which fails the browser's CORS preflight. A safety or policy block counts as a refusal.
- **OpenAI-compatible specifics.** The adapter uses Chat Completions (`POST {baseUrl}/chat/completions`), which all four presets speak, with `response_format` `json_schema` (`strict: true`) and `max_tokens`. It takes the `fixed` shape, because array lengths and ranges are not enforced by every server or routed provider. OpenRouter also gets `provider.require_parameters: true` and `reasoning.effort`, in unconstrained mode too; its routing refusal (the documented 503 "no available model provider that meets your routing requirements", or "no endpoints found that can handle the requested parameters") is retried without `reasoning` (free), and after that counts as a schema rejection; after a 503, which may be a passing outage, the fallback applies to that call only and is not remembered. Only the provider's own error text is shown on a failed card. Local and custom servers get no effort field (a model that cannot think may reject it). In unconstrained mode, Ollama and llama.cpp get `response_format: json_object`, and LM Studio, Custom and OpenRouter get no `response_format`; an answer wrapped in a Markdown code fence is unwrapped. Streamed `reasoning` / `reasoning_content` deltas are `activity`. The Generation record names the preset as the provider, never the URL.

**v1 adapters:**

- Anthropic;
- OpenAI;
- Gemini;
- **OpenAI-compatible**, with a configurable base URL. It covers OpenRouter (with `require_parameters: true`), Ollama, llama.cpp server and LM Studio.

### Schema-rejection fallback

If a provider rejects the schema for a model ("too complex", `400 INVALID_ARGUMENT`):

1. The adapter switches that model to **unconstrained JSON mode**: the schema goes into the prompt, and validation runs afterwards. The invalid-output retry still applies.
2. The app remembers the switch for that model in the settings store.
3. The card's report says "unconstrained output".

In the code: `LlmRequest.unconstrained` asks the adapter for plain JSON (OpenAI: `text.format: json_object`; Gemini: `response_format` without a schema; Anthropic: no `output_config.format`) and puts the schema in the system prompt. The switch is made once per call and is not the automatic retry. A rejection in that mode too is final. The remembered models are `unconstrainedModels` (`provider/model`, where a saved endpoint's provider is its `endpoint:<id>`) in the settings. The debug flag is the URL query `?unconstrained`, which forces the mode for every call.

*Structured-output spike on Anthropic and Gemini* confirms whether this path is needed for those providers.

## Defaults

- The user picks the provider and the model in Settings (an app setting, as in the architecture).
- The default model per provider is **mid-tier**: `gpt-6.2-sol`, `claude-sonnet-5-5` and Gemini Flash, with effort `low`.
- Cheap tiers (`gpt-6-luna`, `claude-haiku-5-5`, Flash-Lite) are selectable but not the default. `gpt-6-luna` under-delivered on rhythmic Prompts and showed the whitespace runaway.
- The defaults are revisited after *Structured-output spike on Anthropic and Gemini*, against the model bar of [Test and evaluation strategy](testing.md#model-bar).
- Measured on OpenAI: ~0.8–1.5k output tokens, ~8–14 s and ~$0.001–0.03 per Variation.

## Generation during Morph

While Morph is engaged, A is locked and the editor is read-only, so the composer and the Prompt sheet target **B**:

- **New sound** is "Generate B": its result replaces B.
- **Refine** refines B.
- Clicking a Variation card makes that Variation B.
- No undo step is created, because undo is suspended during Morph.
- The Generation is still recorded and its Variations go to the Library.
