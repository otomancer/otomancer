// The aggregates of a run and the verdicts on the model bars (docs/testing.md, Automatic metrics and Model bar).
import type { PromptResult, RunInfo, VariationResult } from './types.ts';

export interface Share {
  readonly ok: number;
  readonly total: number;
  /** `null` when there is nothing to measure. */
  readonly share: number | null;
}

export type Status = 'pass' | 'fail' | 'pending';
export type Verdict = Status | 'not judged';

export interface Criterion {
  readonly name: string;
  readonly target: string;
  readonly measured: string;
  readonly status: Status;
}

export interface Tokens {
  readonly input: number;
  readonly cachedInput: number;
  readonly output: number;
}

type Ok = Extract<VariationResult, { outcome: 'ok' }>;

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

const judged = (s: Share, atLeast: number): Status => (s.share !== null && s.share >= atLeast ? 'pass' : 'fail');

export function summarize(run: RunInfo, prompts: readonly PromptResult[]) {
  const all = prompts.flatMap((p) => p.variations);
  const ok = all.filter((v): v is Ok => v.outcome === 'ok');
  const repeats = prompts.flatMap((p) => (p.repeat ? [p.repeat] : []));
  const costs = [...all, ...repeats].map((v) => v.costEstimate);

  const successAfterRetry = share(all, (v) => v.outcome === 'ok');
  const successFirstTry = share(all, (v) => v.outcome === 'ok' && v.retries === 0);
  const loudnessInWindow = share(ok, (v) => v.render.checks.inWindow);
  const language: Record<string, Share> = {};
  for (const code of [...new Set(prompts.map((p) => p.language))]) {
    language[code] = share(prompts.filter((p) => p.language === code).flatMap((p) => p.variations.filter((v): v is Ok => v.outcome === 'ok')), (v) => v.language.pass);
  }
  const latencyMs = { median: percentile(all.map((v) => v.latencyMs), 0.5), p90: percentile(all.map((v) => v.latencyMs), 0.9) };

  const floored = prompts.filter((p) => p.distinctness.noise !== null && p.distinctness.meanPairwise !== null);
  const directionIds = [...new Set(prompts.flatMap((p) => Object.keys(p.distinctness.fromFirst)))];
  const distinctness = {
    meanPairwise: mean(prompts.flatMap((p) => p.distinctness.meanPairwise ?? [])),
    noiseFloor: mean(prompts.flatMap((p) => p.distinctness.noise ?? [])),
    /** Generations whose Variations are, on average, further apart than their own repeat. */
    aboveNoise: share(floored, (p) => p.distinctness.meanPairwise! > p.distinctness.noise!),
    /** Mean distance from Variation 1, per direction. */
    directions: Object.fromEntries(directionIds.map((d) => [d, mean(prompts.flatMap((p) => p.distinctness.fromFirst[d] ?? []))!])),
  };

  const languageShares = Object.values(language);
  const criteria: Criterion[] = [
    { name: 'success after retry', target: '≥ 98 %', measured: percent(successAfterRetry), status: judged(successAfterRetry, 0.98) },
    { name: 'loudness in window', target: '≥ 90 %', measured: percent(loudnessInWindow), status: judged(loudnessInWindow, 0.9) },
    {
      name: 'language, per language',
      target: '≥ 95 %',
      measured: Object.entries(language).map(([code, s]) => `${code} ${percent(s)}`).join(', '),
      status: languageShares.every((s) => judged(s, 0.95) === 'pass') ? 'pass' : 'fail',
    },
    { name: 'usable', target: '≥ 60 %', measured: 'needs blind listening (ticket 28)', status: 'pending' },
    { name: 'mean fit', target: '≥ nearest-neighbour baseline + 0.5', measured: 'needs blind listening (ticket 28)', status: 'pending' },
    {
      name: 'median latency per Variation',
      target: '≤ 20 s',
      measured: latencyMs.median === null ? 'not measured' : `${(latencyMs.median / 1000).toFixed(1)} s`,
      status: latencyMs.median !== null && latencyMs.median <= 20_000 ? 'pass' : 'fail',
    },
  ];
  // A bar is for a full run of the Prompt set.
  const full = run.complete && !run.partial;
  const verdict: Verdict = !full ? 'not judged' : criteria.some((c) => c.status === 'fail') ? 'fail' : criteria.some((c) => c.status === 'pending') ? 'pending' : 'pass';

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
    language,
    distinctness,
    latencyMs,
    tokens: tokens(all),
    repeatTokens: tokens(repeats),
    cost: { total: run.price !== null && costs.every((c) => c !== null) ? costs.reduce((a, c) => a + c!, 0) : null },
    unconstrainedCalls: all.filter((v) => v.unconstrained).length,
    refinementRestores: share(prompts.filter((p) => p.category === 'refinement').flatMap((p) => p.variations.filter((v): v is Ok => v.outcome === 'ok')), (v) => v.corrections.includes('restored')),
    bars: { default: { verdict, criteria }, selectable: (full ? judged(successAfterRetry, 0.9) : 'not judged') as Verdict },
  };
}

export type Metrics = ReturnType<typeof summarize>;
