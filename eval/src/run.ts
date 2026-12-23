// One evaluation run (docs/testing.md, Generation evaluation): the Prompt set against one model, through the code that
// ships. The fan-out, composition, the retry and fallback policy, timeouts, runaway detection, mapping, validation and
// the Generation record are the production `llm` module's.
// Each run gets its own directory, written after every Prompt, so an interrupted run keeps what it paid for.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import type { Adapter, AdapterConfig, LlmRequest, StreamFetch, Usage } from '../../web/src/llm/adapter.ts';
import { createAdapter } from '../../web/src/llm/adapters.ts';
import { createCompatibleAdapter } from '../../web/src/llm/compatible.ts';
import type { CallResult } from '../../web/src/llm/call.ts';
import { CONTRACT_VERSION, DIRECTIONS, MAX_VARIATIONS } from '../../web/src/llm/compose.ts';
import { fanOut } from '../../web/src/llm/fanOut.ts';
import { generationRecord, variationRecord } from '../../web/src/llm/record.ts';
import type { GenerationRecord, VariationRecord } from '../../web/src/llm/record.ts';
import { chainAfter, refinementInput } from '../../web/src/llm/refine.ts';
import type { RefineSource } from '../../web/src/llm/refine.ts';
import type { Correction } from '../../web/src/validation/validate.ts';
import type { FailureClass, Limits } from '../../web/src/llm/variation.ts';
import { PRESETS, checkBaseUrl, isPreset } from '../../web/src/providers/endpoints.ts';
import type { PresetId } from '../../web/src/providers/endpoints.ts';
import { isProvider } from '../../web/src/providers/models.ts';
import type { Provider } from '../../web/src/providers/models.ts';
import { correctLevel } from '../../web/src/loudness/level.ts';
import type { LevelResult } from '../../web/src/loudness/level.ts';
import { measurePatch } from '../../web/src/loudness/measure.ts';
import { runNative, wasmPath } from '../../scripts/lib/render.ts';
import { patchDistance } from './distance.ts';
import { writeJson } from './files.ts';
import { checkLanguage } from './language.ts';
import { summarize } from './metrics.ts';
import { KEY_VARIABLES, redactor } from './redact.ts';
import { loadFactorySet } from './factorySet.ts';
import { loadPromptSet } from './promptSet.ts';
import type { EvalPrompt, PromptSet } from './promptSet.ts';
import { renderReport } from './report.ts';
import type { LevelChange, PromptResult, Price, RenderResult, RunInfo, VariationMetrics } from './types.ts';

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
  /** `factory`: run 0 (docs/factory-patches.md, Production): the factory batch's 20 Prompts, no noise floor, judged against no bar. */
  readonly batch?: 'factory';
  /** Only these Prompt ids: a partial run, which is judged against no bar. */
  readonly only?: readonly string[] | undefined;
  /** Repeat Variation 1 of each Prompt, for the noise floor (default). */
  readonly noiseFloor?: boolean;
  /** Where the run directory is made. */
  readonly runsDir: string;
}

/** The level correction of the app, measured with the WASM core as the app does (the same `correctLevel` and `measurePatch`). */
export function wasmLevelling(): (patch: PatchJson) => Promise<LevelResult> {
  if (!existsSync(wasmPath)) throw new Error(`${wasmPath} is missing: run "pnpm build:wasm" first`);
  const module = new WebAssembly.Module(readFileSync(wasmPath));
  return (patch) => correctLevel(patch, async (p) => measurePatch(module, p));
}

export interface RunDeps {
  /** Test seam: the level correction (default: the app's, over the WASM core). */
  readonly levelling?: (patch: PatchJson) => Promise<LevelResult>;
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

export function connect(options: Pick<RunOptions, 'provider' | 'baseUrl'>, deps: Pick<RunDeps, 'env' | 'fetchFn'>): Adapter {
  const { provider, baseUrl } = options;
  if (!isProvider(provider) && !isPreset(provider)) throw new Error(`unknown provider "${provider}"`);
  const variable = KEY_VARIABLES[provider];
  const key = deps.env[variable]?.trim() || undefined;
  const config: Pick<AdapterConfig, 'apiKey'> = key !== undefined ? { apiKey: key } : {};
  if (isProvider(provider)) {
    if (baseUrl !== undefined) throw new Error(`${provider} takes no base URL`);
    if (key === undefined) throw new Error(`set the ${variable} environment variable`);
    return createAdapter(provider, config, deps.fetchFn);
  }
  const preset = PRESETS[provider];
  if (baseUrl !== undefined && preset.keyRequired) throw new Error(`${provider} takes no base URL`);
  const url = baseUrl ?? preset.baseUrl;
  if (checkBaseUrl(url) !== null) throw new Error('the base URL must be https (or http on this computer), with no credentials, query or fragment');
  if (key === undefined && preset.keyRequired) throw new Error(`set the ${variable} environment variable`);
  return createCompatibleAdapter({ baseUrl: url, ...config }, provider, deps.fetchFn);
}

/** `<date>_<model>`, safe as a file name, never one that exists. */
function newRunDir(runsDir: string, date: Date, model: string, unconstrained: boolean, batch: boolean): string {
  const base = join(runsDir, `${date.toISOString().slice(0, 10)}_${model.replace(/[^A-Za-z0-9._-]+/g, '-')}${unconstrained ? '_unconstrained' : ''}${batch ? '_run0' : ''}`);
  let dir = base;
  for (let n = 2; existsSync(dir); n++) dir = `${base}-${n}`;
  mkdirSync(join(dir, 'patches'), { recursive: true });
  mkdirSync(join(dir, 'renders'), { recursive: true });
  return dir;
}

export const costOf = (usage: Usage, price: Price | undefined): number | null =>
  price === undefined ? null : ((usage.inputTokens - usage.cachedInputTokens) * price.input + usage.cachedInputTokens * price.cachedInput + usage.outputTokens * price.output) / 1e6;

/** A call's result with every text the provider or the model wrote cleared of keys, whatever their length. */
export function scrubbed(result: CallResult, redact: (text: string) => string): CallResult {
  if (!result.ok) return { ...result, ...(result.message !== undefined ? { message: redact(result.message) } : {}), ...(result.providerText !== undefined ? { providerText: redact(result.providerText) } : {}) };
  const clean = (value: unknown) => (typeof value === 'string' ? redact(value) : value);
  return {
    ...result,
    patch: { ...result.patch, name: redact(result.patch.name), macros: result.patch.macros.map((m) => ({ ...m, name: redact(m.name) })) },
    explanation: redact(result.explanation),
    ...(result.imageReading !== undefined ? { imageReading: redact(result.imageReading) } : {}),
    report: result.report.map((c) => ({ ...c, from: clean(c.from), to: clean(c.to) })),
  };
}

const levelChange = (report: readonly Correction[]): LevelChange | null => {
  const c = report.find((x) => x.kind === 'levelled');
  return c?.level && typeof c.from === 'number' && typeof c.to === 'number' ? { lufsBefore: c.from, lufsAfter: c.to, levelBefore: c.level.from, levelAfter: c.level.to } : null;
};

/** Renders the Patch with the standard loudness test signal and applies the render checks. */
export function render(patch: PatchJson, wav: string): RenderResult {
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
  const set = deps.promptSet ?? (options.batch === 'factory' ? loadFactorySet().batchPromptSet() : loadPromptSet());
  const unknown = (options.only ?? []).filter((id) => !set.prompts.some((p) => p.id === id));
  if (unknown.length > 0) throw new Error(`no such Prompt: ${unknown.join(', ')}`);
  const prompts = options.only ? set.prompts.filter((p) => options.only!.includes(p.id)) : set.prompts;
  const adapter = connect(options, deps);
  const redact = redactor(deps.env);
  const log = (line: string) => deps.log?.(line);
  const levelling = deps.levelling ?? wasmLevelling();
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
    ...(options.batch ? { batch: options.batch } : {}),
    // Run 0 needs no noise floor: choosing by ear is its listening.
    noiseFloor: options.batch === undefined && options.noiseFloor !== false,
    price: options.price ?? null,
    startedAt: now().toISOString(),
    complete: false,
  };
  const dir = newRunDir(options.runsDir, now(), options.model, forced, options.batch !== undefined);
  const write = (path: string, value: unknown) => writeJson(join(dir, path), value);
  const records: GenerationRecord[] = [];
  const results: PromptResult[] = [];
  const save = (run: RunInfo) => {
    const metrics = summarize(run, results);
    write('run.json', run);
    write('records.json', records);
    write('results.json', { prompts: results });
    write('metrics.json', metrics);
    writeFileSync(join(dir, 'report.md'), renderReport(run, metrics));
  };

  /** The Variations at `indices`, through the app's own fan-out, with the class of every failed attempt. */
  async function generate(prompt: EvalPrompt, source: RefineSource | null, indices: readonly number[]): Promise<{ result: CallResult; attemptFailures: FailureClass[] }[]> {
    const attemptFailures = indices.map((): FailureClass[] => []);
    const results: CallResult[] = [];
    await fanOut(
      {
        adapter,
        model: options.model,
        text: prompt.text,
        ...(source ? { refinement: refinementInput(source) } : {}),
        effort,
        unconstrained: forced || remembered,
        levelling,
        signal: new AbortController().signal,
        onFallback: (_index, lasting) => {
          if (lasting) remembered = true;
        },
        onAttempt: (index, attempt) => {
          if (!attempt.ok) attemptFailures[indices.indexOf(index)]!.push(attempt.failure);
        },
        ...(deps.sleep ? { sleep: deps.sleep } : {}),
        ...(deps.limits ? { limits: deps.limits } : {}),
      },
      indices,
      // Nothing cancels a run, so there is always a result.
      (index, result) => void (results[indices.indexOf(index)] = scrubbed(result!, redact)),
    );
    return results.map((result, i) => ({ result, attemptFailures: attemptFailures[i]! }));
  }

  for (const [n, prompt] of prompts.entries()) {
    const source: RefineSource | null = prompt.source ? { entryId: null, name: prompt.source.name, patch: prompt.source.patch, provenance: prompt.source.provenance } : null;
    const calls = await generate(prompt, source, Array.from({ length: MAX_VARIATIONS }, (_, i) => i));
    if (calls.some((c) => !c.result.ok && c.result.failure === 'auth')) {
      // Nothing more would succeed. A run that has no result yet leaves nothing behind.
      if (n === 0) rmSync(dir, { recursive: true, force: true });
      throw new Error(`${options.provider} rejected the key; the run stopped at Prompt ${prompt.id}`);
    }
    const chain = source ? chainAfter(source, prompt.text) : null;
    const patches: PatchJson[] = [];
    const variations: VariationMetrics[] = [];
    const recorded: VariationRecord[] = [];
    for (const [i, { result, attemptFailures }] of calls.entries()) {
      const id = `${prompt.id}_v${i + 1}`;
      const direction = DIRECTIONS[i]!.id;
      const costEstimate = costOf(result.usage, options.price);
      recorded.push(variationRecord(i, result, result.ok ? id : null, costEstimate));
      const metrics = { variation: i + 1, direction, attemptFailures, retries: result.retries, unconstrained: result.unconstrained, usage: result.usage, latencyMs: result.latencyMs, costEstimate };
      if (!result.ok) {
        variations.push({ ...metrics, outcome: 'failed', failure: result.failure, corrections: [] });
        continue;
      }
      const { patch, explanation } = result;
      patches.push(patch);
      // The "Patch with provenance" shape of a Library export, so the render tool and the app both read it.
      write(`patches/${id}.json`, {
        patch,
        provenance: { ...(chain ? chain : { prompt: prompt.text }), explanation, provider: options.provider, model: options.model },
      });
      variations.push({
        ...metrics,
        outcome: 'ok',
        id,
        corrections: result.report.flatMap((c) => (c.kind === 'levelled' ? [] : [c.kind])),
        render: render(patch, join(dir, 'renders', `${id}.wav`)),
        level: levelChange(result.report),
        language: checkLanguage(prompt.language, { name: patch.name, macroNames: patch.macros.map((m) => m.name), explanation }),
      });
    }

    // The noise floor: how far Variation 1 lands from a repeat of the very same call.
    const first = calls[0]!.result;
    let repeat: PromptResult['repeat'] = null;
    let noise: number | null = null;
    if (info.noiseFloor) {
      const { result } = (await generate(prompt, source, [0]))[0]!;
      repeat = { ok: result.ok, usage: result.usage, costEstimate: costOf(result.usage, options.price) };
      if (result.ok && first.ok) noise = patchDistance(first.patch, result.patch);
    }
    const pairs = patches.flatMap((a, i) => patches.slice(i + 1).map((b) => patchDistance(a, b)));
    const fromFirst: Record<string, number> = {};
    if (first.ok) for (const [i, { result }] of calls.entries()) if (i > 0 && result.ok) fromFirst[DIRECTIONS[i]!.id] = patchDistance(first.patch, result.patch);

    records.push(generationRecord({ id: prompt.id, createdAt: now().getTime(), text: prompt.text, source, provider: options.provider, model: options.model, effort, variations: recorded }));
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
