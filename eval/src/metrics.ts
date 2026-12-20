// The aggregates of a run and the verdicts on the model bars (docs/testing.md, Automatic metrics and Model bar).
import { noVerdict } from './baseline.ts';
import type { Listening } from './listening.ts';
import type { PromptResult, RunInfo, VariationMetrics } from './types.ts';

/** The thresholds of the model bars (docs/testing.md, Model bar). */
export const BARS = {
  default: { success: 0.98, inWindow: 0.9, language: 0.95, usable: 0.6, fitAboveBaseline: 0.5, medianLatencyMs: 20_000 },
  /** Generations whose Variations the listener finds clearly distinct (Contract levers, Directions). */
  distinct: 0.8,
  selectable: { success: 0.9 },
} as const;

/** The loudness fallback is called for above this share of Patches outside the window. */
export const LOUDNESS_FALLBACK_OUTSIDE = 1 - BARS.default.inWindow;

export const atLeast = (threshold: number): string => `≥ ${Math.round(threshold * 100)} %`;

export interface Share {
  readonly ok: number;
  readonly total: number;
  /** `null` when there is nothing to measure. */
  readonly share: number | null;
}

export type Verdict = 'pass' | 'fail' | 'pending' | 'not judged';

export interface Criterion {
  readonly name: string;
  readonly target: string;
  readonly measured: string;
  readonly status: Verdict;
}

export interface Tokens {
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
}

type Ok = Extract<VariationMetrics, { outcome: 'ok' }>;

const share = <T>(items: readonly T[], test: (t: T) => boolean): Share => {
  const ok = items.filter(test).length;
  return { ok, total: items.length, share: items.length > 0 ? ok / items.length : null };
};

const counts = (values: readonly string[]): Record<string, number> => values.reduce<Record<string, number>>((m, v) => ((m[v] = (m[v] ?? 0) + 1), m), {});

const mean = (values: readonly number[]): number | null => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** Nearest rank: the smallest value with at least `p` of the values at or below it; the median of an even count averages. */
function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  if (p === 0.5 && s.length % 2 === 0) return (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
  return s[Math.ceil(p * s.length) - 1]!;
}

const tokens = (items: readonly { usage: { inputTokens: number; cachedInputTokens: number; outputTokens: number } }[]): Tokens =>
  items.reduce((t, { usage }) => ({ input: t.input + usage.inputTokens, cachedInput: t.cachedInput + usage.cachedInputTokens, output: t.output + usage.outputTokens }), { input: 0, cachedInput: 0, output: 0 });

export const percent = (s: Share): string => (s.share === null ? 'not measured' : `${(100 * s.share).toFixed(1)} % (${s.ok}/${s.total})`);

const judged = (s: Share, threshold: number): 'pass' | 'fail' => (s.share !== null && s.share >= threshold ? 'pass' : 'fail');

/** The two criteria of the default bar that only an ear can measure. Pending until every item is scored. */
function listeningCriteria(listening: Listening | null): Criterion[] {
  const usable = { name: 'usable', target: atLeast(BARS.default.usable) };
  const fit = { name: 'mean fit', target: `≥ nearest-neighbour baseline + ${BARS.default.fitAboveBaseline}` };
  if (!listening) {
    const waiting = { measured: 'needs blind listening (pnpm eval:listen)', status: 'pending' as const };
    return [{ ...usable, ...waiting }, { ...fit, ...waiting }];
  }
  const unfinished = listening.complete ? '' : ` (listening incomplete: ${listening.rated} of ${listening.items} items)`;
  const { model, baseline, generations } = listening.fit;
  const { candidates, required } = listening.baseline;
  const without = candidates < required ? noVerdict(candidates) : baseline === null ? 'no baseline verdict: no baseline output was scored' : null;
  return [
    { ...usable, measured: `${percent(listening.usable)}${unfinished}`, status: listening.complete ? judged(listening.usable, BARS.default.usable) : 'pending' },
    {
      ...fit,
      measured: `${score(model)}${without ? `; ${without}` : ` against ${score(baseline)} (${generations} Generations)`}${unfinished}`,
      status: without || unfinished || model === null || baseline === null ? 'pending' : model - baseline >= BARS.default.fitAboveBaseline - 1e-9 ? 'pass' : 'fail',
    },
  ];
}

export const score = (x: number | null): string => (x === null ? 'not measured' : x.toFixed(2));

/** A bar or a lever is judged on a full run of the Prompt set only. */
export const isFullRun = (run: RunInfo): boolean => run.complete && !run.partial && run.batch === undefined;

export function summarize(run: RunInfo, prompts: readonly PromptResult[], listening: Listening | null = null) {
  const all = prompts.flatMap((p) => p.variations);
  const ok = all.filter((v): v is Ok => v.outcome === 'ok');
  const repeats = prompts.flatMap((p) => (p.repeat ? [p.repeat] : []));
  const costs = [...all, ...repeats].map((v) => v.costEstimate);

  const successAfterRetry = share(all, (v) => v.outcome === 'ok');
  const successFirstTry = share(all, (v) => v.outcome === 'ok' && v.retries === 0);
  // The verdict is the corrected figure: the render of the Patch the app shows. The other is what the model made.
  const loudnessInWindow = share(ok, (v) => v.render.checks.inWindow);
  const loudnessUncorrected = share(ok, (v) => (v.level ? Math.abs(v.level.lufsBefore + 18) <= 6 : v.render.checks.inWindow));
  const levelled = share(ok, (v) => v.level !== null);
  const language: Record<string, Share> = {};
  for (const code of [...new Set(prompts.map((p) => p.language))]) {
    language[code] = share(prompts.filter((p) => p.language === code).flatMap((p) => p.variations.filter((v): v is Ok => v.outcome === 'ok')), (v) => v.language.pass);
  }
  const latencyMs = { median: percentile(all.map((v) => v.latencyMs), 0.5), p90: percentile(all.map((v) => v.latencyMs), 0.9) };

  // Distances and noise floor are compared over the same Generations: those whose repeat gave a floor.
  const floored = prompts.filter((p) => p.distinctness.noise !== null && p.distinctness.meanPairwise !== null);
  const compared = floored.length > 0 ? floored : prompts;
  const directionIds = [...new Set(prompts.flatMap((p) => Object.keys(p.distinctness.fromFirst)))];
  const distinctness = {
    meanPairwise: mean(compared.flatMap((p) => p.distinctness.meanPairwise ?? [])),
    noiseFloor: mean(floored.flatMap((p) => p.distinctness.noise ?? [])),
    /** Generations whose Variations are, on average, further apart than their own repeat. */
    aboveNoise: share(floored, (p) => p.distinctness.meanPairwise! > p.distinctness.noise!),
    /** Per direction: the mean distance from Variation 1, and the noise floor of the same Generations. */
    directions: Object.fromEntries(
      directionIds.map((d) => {
        const has = prompts.filter((p) => p.distinctness.fromFirst[d] !== undefined);
        const withFloor = has.filter((p) => p.distinctness.noise !== null);
        const over = withFloor.length > 0 ? withFloor : has;
        return [d, { distance: mean(over.map((p) => p.distinctness.fromFirst[d]!))!, noiseFloor: mean(withFloor.map((p) => p.distinctness.noise!)), generations: over.length }];
      }),
    ),
  };

  const languageShares = Object.values(language);
  const bar = BARS.default;
  const criteria: Criterion[] = [
    { name: 'success after retry', target: atLeast(bar.success), measured: percent(successAfterRetry), status: judged(successAfterRetry, bar.success) },
    { name: 'loudness in window', target: atLeast(bar.inWindow), measured: percent(loudnessInWindow), status: judged(loudnessInWindow, bar.inWindow) },
    {
      name: 'language, per language',
      target: atLeast(bar.language),
      measured: Object.entries(language).map(([code, s]) => `${code} ${percent(s)}`).join(', '),
      status: languageShares.every((s) => judged(s, bar.language) === 'pass') ? 'pass' : 'fail',
    },
    ...listeningCriteria(listening),
    {
      name: 'median latency per Variation',
      target: `≤ ${bar.medianLatencyMs / 1000} s`,
      measured: latencyMs.median === null ? 'not measured' : `${(latencyMs.median / 1000).toFixed(1)} s`,
      status: latencyMs.median !== null && latencyMs.median <= bar.medianLatencyMs ? 'pass' : 'fail',
    },
  ];
  // The default bar is about what the app sends by default: a forced unconstrained run is not that.
  const judgeDefault = isFullRun(run) && !run.unconstrained;
  const rows: Criterion[] = judgeDefault ? criteria : criteria.map((c) => ({ ...c, status: 'not judged' }));
  const verdict: Verdict = !judgeDefault ? 'not judged' : criteria.some((c) => c.status === 'fail') ? 'fail' : criteria.some((c) => c.status === 'pending') ? 'pending' : 'pass';

  return {
    variations: all.length,
    successAfterRetry,
    successFirstTry,
    failureClasses: counts(all.flatMap((v) => (v.outcome === 'failed' ? [v.failure] : []))),
    attemptFailures: counts(all.flatMap((v) => v.attemptFailures)),
    corrections: counts(all.flatMap((v) => v.corrections)),
    correctedVariations: share(ok, (v) => v.corrections.length > 0),
    nonSilent: share(ok, (v) => v.render.checks.nonSilent),
    noClipping: share(ok, (v) => v.render.checks.noClipping),
    noNaN: share(ok, (v) => v.render.checks.noNaN),
    loudnessInWindow,
    loudnessUncorrected,
    levelled,
    language,
    distinctness,
    latencyMs,
    tokens: tokens(all),
    repeatTokens: tokens(repeats),
    cost: { total: run.price !== null && costs.every((c) => c !== null) ? costs.reduce((a, c) => a + c!, 0) : null },
    listening,
    unconstrainedCalls: all.filter((v) => v.unconstrained).length,
    refinementRestores: share(prompts.filter((p) => p.category === 'refinement').flatMap((p) => p.variations.filter((v): v is Ok => v.outcome === 'ok')), (v) => v.corrections.includes('restored')),
    bars: { default: { verdict, criteria: rows }, selectable: (isFullRun(run) ? judged(successAfterRetry, BARS.selectable.success) : 'not judged') as Verdict },
  };
}

export type Metrics = ReturnType<typeof summarize>;
