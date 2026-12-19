// One evaluation run (docs/testing.md, Generation evaluation): the Prompt set against one model, through the code that
// ships. Composition, the retry and fallback policy, timeouts, runaway detection, mapping and validation are the
// production `llm` module's; the fan-out mirrors `state/generation.ts` (4 Variations in parallel, one per direction).
// Each run gets its own directory, written after every Prompt, so an interrupted run keeps what it paid for.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definition } from '@llm-synth/schema';
import type { PatchJson } from '@llm-synth/schema';
import type { Adapter, AdapterConfig, LlmRequest, StreamFetch, Usage } from '../../web/src/llm/adapter.ts';
import { createAdapter } from '../../web/src/llm/adapters.ts';
import { createCompatibleAdapter } from '../../web/src/llm/compatible.ts';
import { runCall } from '../../web/src/llm/call.ts';
import type { CallResult } from '../../web/src/llm/call.ts';
import { CONTRACT_VERSION, DIRECTIONS, MAX_VARIATIONS, composeRequest } from '../../web/src/llm/compose.ts';
import type { GenerationRecord, VariationRecord } from '../../web/src/llm/record.ts';
import { chainAfter, refinementInput } from '../../web/src/llm/refine.ts';
import type { RefineSource } from '../../web/src/llm/refine.ts';
import type { FailureClass, Limits } from '../../web/src/llm/variation.ts';
import { PRESETS, checkBaseUrl, isPreset } from '../../web/src/providers/endpoints.ts';
import type { PresetId } from '../../web/src/providers/endpoints.ts';
import { isProvider } from '../../web/src/providers/models.ts';
import type { Provider } from '../../web/src/providers/models.ts';
import { runNative } from '../../scripts/lib/render.ts';
import { patchDistance } from './distance.ts';
import { checkLanguage } from './language.ts';
import { summarize } from './metrics.ts';
import { loadPromptSet } from './promptSet.ts';
import type { EvalPrompt, PromptSet } from './promptSet.ts';
import { renderReport } from './report.ts';
import type { PromptResult, Price, RenderResult, RunInfo, VariationResult } from './types.ts';

export interface RunOptions {
  /** A first-party provider, or the preset of an OpenAI-compatible server. */
  readonly provider: string;
  readonly model: string;
  readonly effort?: LlmRequest['effort'];
  /** Only for the local and custom presets; the others have a fixed URL. Never written to the run. */
  readonly baseUrl?: string;
  /** Force unconstrained JSON mode on every call. */
  readonly unconstrained?: boolean;
  /** USD per million tokens. Without it no cost is estimated. */
  readonly price?: Price;
  /** Only these Prompt ids: a partial run, which is judged against no bar. */
  readonly only?: readonly string[] | undefined;
  /** Repeat Variation 1 of each Prompt, for the noise floor (default). */
  readonly noiseFloor?: boolean;
  /** Where the run directory is made. */
  readonly runsDir: string;
}

export interface RunDeps {
  readonly fetchFn: StreamFetch;
  /** Where API keys come from. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
  readonly log?: (line: string) => void;
  readonly promptSet?: PromptSet;
  /** Test seams for the call limits and the retry wait. */
  readonly limits?: Limits;
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const KEY_VARIABLES: Readonly<Record<Provider | PresetId, string>> = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  ollama: 'LLM_SYNTH_ENDPOINT_API_KEY',
  llamacpp: 'LLM_SYNTH_ENDPOINT_API_KEY',
  lmstudio: 'LLM_SYNTH_ENDPOINT_API_KEY',
  custom: 'LLM_SYNTH_ENDPOINT_API_KEY',
};

/** A shorter "key" is a local server's placeholder, not a secret, and replacing it would mangle ordinary words. */
const SECRET_LENGTH = 8;

/** Removes the key from anything that is written or shown: a provider's error or a model's answer may echo it. */
export function redactor(key: string | undefined): (text: string) => string {
  if (key === undefined || key.length < SECRET_LENGTH) return (text) => text;
  const forms = [key, JSON.stringify(key).slice(1, -1)];
  return (text) => forms.reduce((t, k) => t.replaceAll(k, '[redacted]'), text);
}

function connect(options: RunOptions, deps: RunDeps): { adapter: Adapter; key: string | undefined } {
  const { provider, baseUrl } = options;
  if (!isProvider(provider) && !isPreset(provider)) throw new Error(`unknown provider "${provider}"`);
  const variable = KEY_VARIABLES[provider];
  const key = deps.env[variable]?.trim() || undefined;
  const config: Pick<AdapterConfig, 'apiKey'> = key !== undefined ? { apiKey: key } : {};
  if (isProvider(provider)) {
    if (baseUrl !== undefined) throw new Error(`${provider} takes no base URL`);
    if (key === undefined) throw new Error(`set the ${variable} environment variable`);
    return { adapter: createAdapter(provider, config, deps.fetchFn), key };
  }
  const preset = PRESETS[provider];
  if (baseUrl !== undefined && preset.keyRequired) throw new Error(`${provider} takes no base URL`);
  const url = baseUrl ?? preset.baseUrl;
  if (checkBaseUrl(url) !== null) throw new Error('the base URL must be https (or http on this computer), with no credentials, query or fragment');
  if (key === undefined && preset.keyRequired) throw new Error(`set the ${variable} environment variable`);
  return { adapter: createCompatibleAdapter({ baseUrl: url, ...config }, provider, deps.fetchFn), key };
}

/** `<date>_<model>`, safe as a file name, never one that exists. */
function newRunDir(runsDir: string, date: Date, model: string, unconstrained: boolean): string {
  const base = join(runsDir, `${date.toISOString().slice(0, 10)}_${model.replace(/[^A-Za-z0-9._-]+/g, '-')}${unconstrained ? '_unconstrained' : ''}`);
  let dir = base;
  for (let n = 2; existsSync(dir); n++) dir = `${base}-${n}`;
  mkdirSync(join(dir, 'patches'), { recursive: true });
  mkdirSync(join(dir, 'renders'), { recursive: true });
  return dir;
}

const costOf = (usage: Usage, price: Price | undefined): number | null =>
  price === undefined ? null : ((usage.inputTokens - usage.cachedInputTokens) * price.input + usage.cachedInputTokens * price.cachedInput + usage.outputTokens * price.output) / 1e6;

/** Renders the Patch with the standard loudness test signal and applies the render checks. */
function render(patch: PatchJson, wav: string): RenderResult {
  const native = runNative(patch, ['--out', wav]);
  const report = native.report;
  if (!report) throw new Error(`the render tool failed: ${native.stderr}`);
  return {
    lufs: report.lufs,
    truePeakDbtp: report.truePeakDbtp,
    nonFinite: report.nonFinite,
    checks: {
      nonSilent: report.nonSilent,
      // `null` is -infinity: digital silence has no peak to clip.
      noClipping: report.truePeakDbtp === null || report.truePeakDbtp <= 0,
      noNaN: report.nonFinite === 0,
      inWindow: report.lufs !== null && Math.abs(report.lufs + 18) <= 6,
    },
  };
}

export async function runEvaluation(options: RunOptions, deps: RunDeps): Promise<{ dir: string }> {
  const set = deps.promptSet ?? loadPromptSet();
  const unknown = (options.only ?? []).filter((id) => !set.prompts.some((p) => p.id === id));
  if (unknown.length > 0) throw new Error(`no such Prompt: ${unknown.join(', ')}`);
  const prompts = options.only ? set.prompts.filter((p) => options.only!.includes(p.id)) : set.prompts;
  const { adapter, key } = connect(options, deps);
  const redact = redactor(key);
  const log = (line: string) => deps.log?.(redact(line));
  const now = deps.now ?? (() => new Date());
  const effort = options.effort ?? 'low';
  const forced = options.unconstrained === true;
  // As the app does once a provider has rejected the schema for the model: later calls start unconstrained.
  let remembered = false;

  const info: RunInfo = {
    runFormat: 1,
    identity: { promptSetVersion: set.promptSetVersion, contractVersion: CONTRACT_VERSION, schemaVersion: definition.schemaVersion, provider: options.provider, model: options.model, effort },
    unconstrained: forced,
    partial: prompts.length < set.prompts.length,
    noiseFloor: options.noiseFloor !== false,
    price: options.price ?? null,
    startedAt: now().toISOString(),
    complete: false,
  };
  const dir = newRunDir(options.runsDir, now(), options.model, forced);
  const write = (path: string, value: unknown) => writeFileSync(join(dir, path), redact(typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`));
  const records: GenerationRecord[] = [];
  const results: PromptResult[] = [];
  const save = (run: RunInfo) => {
    const metrics = summarize(run, results);
    write('run.json', run);
    write('records.json', records);
    write('results.json', { prompts: results });
    write('metrics.json', metrics);
    write('report.md', renderReport(run, metrics));
  };

  async function call(prompt: EvalPrompt, source: RefineSource | null, index: number): Promise<{ result: CallResult; attemptFailures: FailureClass[] }> {
    const refinement = source ? refinementInput(source) : null;
    const attemptFailures: FailureClass[] = [];
    const result = await runCall({
      adapter,
      makeRequest: (unconstrained) => composeRequest({ shape: adapter.shape, model: options.model, prompt: prompt.text, direction: DIRECTIONS[index]!, effort, unconstrained, ...(refinement ? { refinement } : {}) }),
      ...(refinement ? { refinement: { base: refinement.patch } } : {}),
      signal: new AbortController().signal,
      unconstrained: forced || remembered || !adapter.capabilities.constrainedOutput(options.model),
      onFallback: (lasting) => {
        if (lasting) remembered = true;
      },
      onAttempt: (attempt) => {
        if (!attempt.ok) attemptFailures.push(attempt.failure);
      },
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      ...(deps.limits ? { limits: deps.limits } : {}),
    });
    return { result, attemptFailures };
  }

  for (const [n, prompt] of prompts.entries()) {
    const source: RefineSource | null = prompt.source ? { entryId: null, name: prompt.source.name, patch: prompt.source.patch, provenance: prompt.source.provenance } : null;
    const calls = await Promise.all(Array.from({ length: MAX_VARIATIONS }, (_, i) => call(prompt, source, i)));
    if (calls.some((c) => !c.result.ok && c.result.failure === 'auth')) {
      // Nothing more would succeed. A run that has no result yet leaves nothing behind.
      if (n === 0) rmSync(dir, { recursive: true, force: true });
      throw new Error(`${options.provider} rejected the key; the run stopped at Prompt ${prompt.id}`);
    }
    const chain = source ? chainAfter(source, prompt.text) : null;
    const patches: PatchJson[] = [];
    const variations: VariationResult[] = [];
    const recorded: VariationRecord[] = [];
    for (const [i, { result, attemptFailures }] of calls.entries()) {
      const id = `${prompt.id}_v${i + 1}`;
      const direction = DIRECTIONS[i]!.id;
      const costEstimate = costOf(result.usage, options.price);
      const shared = { usage: result.usage, latencyMs: result.latencyMs, retries: result.retries, costEstimate, ...(result.unconstrained ? { unconstrained: true } : {}) };
      const metrics = { variation: i + 1, direction, attemptFailures, retries: result.retries, unconstrained: result.unconstrained, usage: result.usage, latencyMs: result.latencyMs, costEstimate };
      if (!result.ok) {
        recorded.push({ direction, outcome: { kind: 'failed', failure: result.failure }, validationReport: [], ...shared });
        variations.push({ ...metrics, outcome: 'failed', failure: result.failure, corrections: [] });
        continue;
      }
      const { patch, explanation } = result;
      patches.push(patch);
      recorded.push({
        direction,
        outcome: { kind: 'ok', entryId: id },
        explanation,
        validationReport: result.report,
        ...(result.changesMacros !== undefined ? { changesMacros: result.changesMacros, changesPattern: result.changesPattern === true } : {}),
        ...shared,
      });
      // The "Patch with provenance" shape of a Library export, so the render tool and the app both read it.
      write(`patches/${id}.json`, {
        patch,
        provenance: { ...(chain ? chain : { prompt: prompt.text }), explanation, provider: options.provider, model: options.model },
      });
      variations.push({
        ...metrics,
        outcome: 'ok',
        id,
        corrections: result.report.map((c) => c.kind),
        render: render(patch, join(dir, 'renders', `${id}.wav`)),
        language: checkLanguage(prompt.language, { name: patch.name, macroNames: patch.macros.map((m) => m.name), explanation }),
      });
    }

    // The noise floor: how far Variation 1 lands from a repeat of the very same call.
    const first = calls[0]!.result;
    let repeat: PromptResult['repeat'] = null;
    let noise: number | null = null;
    if (info.noiseFloor) {
      const { result } = await call(prompt, source, 0);
      repeat = { ok: result.ok, usage: result.usage, costEstimate: costOf(result.usage, options.price) };
      if (result.ok && first.ok) noise = patchDistance(first.patch, result.patch);
    }
    const pairs = patches.flatMap((a, i) => patches.slice(i + 1).map((b) => patchDistance(a, b)));
    const fromFirst: Record<string, number> = {};
    if (first.ok) for (const [i, { result }] of calls.entries()) if (i > 0 && result.ok) fromFirst[DIRECTIONS[i]!.id] = patchDistance(first.patch, result.patch);

    records.push({
      id: prompt.id,
      createdAt: now().getTime(),
      kind: source ? 'refinement' : 'new',
      text: prompt.text,
      provider: options.provider,
      model: options.model,
      effort,
      schemaVersion: definition.schemaVersion,
      contractVersion: CONTRACT_VERSION,
      variations: recorded,
    });
    results.push({
      id: prompt.id,
      category: prompt.category,
      language: prompt.language,
      text: prompt.text,
      variations,
      repeat,
      distinctness: { meanPairwise: pairs.length > 0 ? pairs.reduce((a, b) => a + b, 0) / pairs.length : null, fromFirst, noise },
    });
    save(info);
    // The provider's words go to the terminal only: a wrong model id or a down server shows at the first Prompt.
    const failures = calls.flatMap(({ result }) => (result.ok ? [] : [`${result.failure}${result.message ? ` (${result.message})` : ''}`]));
    log(`${n + 1}/${prompts.length} ${prompt.id}: ${variations.length - failures.length}/${variations.length} ok${failures.length > 0 ? `; ${[...new Set(failures)].join(', ')}` : ''}`);
  }
  save({ ...info, finishedAt: now().toISOString(), complete: true });
  return { dir };
}
