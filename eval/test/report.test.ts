// Aggregation, the model bars and the contract levers (docs/testing.md), on hand-made results with known answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../src/metrics.ts';
import { renderReport } from '../src/report.ts';
import type { PromptResult, RunInfo, VariationResult } from '../src/types.ts';

const run: RunInfo = {
  runFormat: 1,
  identity: { promptSetVersion: 1, contractVersion: 'c1-abc', schemaVersion: 1, provider: 'openai', model: 'some-model', effort: 'low' },
  unconstrained: false,
  partial: false,
  noiseFloor: true,
  price: null,
  startedAt: '2026-12-19T10:00:00.000Z',
  complete: true,
};

const usage = { inputTokens: 100, cachedInputTokens: 80, outputTokens: 10 };
const LANGUAGES = ['en', 'it', 'fr', 'es', 'de', 'ja', 'zh-Hans'];

interface Spec {
  latencyMs?: number;
  inWindow?: boolean;
  languageOk?: boolean;
  failed?: boolean;
  retried?: boolean;
}

function variation(i: number, s: Spec = {}): VariationResult {
  const base = { variation: i + 1, direction: ['faithful', 'timbre', 'movement', 'space'][i]!, attemptFailures: s.retried ? (['runaway'] as const) : ([] as const), retries: s.retried ? 1 : 0, unconstrained: false, corrections: ['clamped'] as const, usage, latencyMs: s.latencyMs ?? 8000, costEstimate: null };
  if (s.failed) return { ...base, outcome: 'failed', failure: 'timeout', corrections: [] };
  return {
    ...base,
    outcome: 'ok',
    id: `p_v${i + 1}`,
    render: { lufs: s.inWindow === false ? -30 : -18, truePeakDbtp: -3, nonFinite: 0, checks: { nonSilent: true, noClipping: true, noNaN: true, inWindow: s.inWindow !== false } },
    language: { pass: s.languageOk !== false, identified: 'en', scriptOk: true },
  };
}

/** One Generation per language; `specs[i]` adjusts Variation i of the first. */
const results = (specs: Spec[] = [], all: Spec = {}): PromptResult[] =>
  LANGUAGES.map((language, p) => ({
    id: `p${p}`,
    category: 'language',
    language,
    text: 'x',
    variations: [0, 1, 2, 3].map((i) => variation(i, { ...all, ...(p === 0 ? specs[i] : {}) })),
    repeat: { ok: true, usage, costEstimate: null },
    distinctness: { meanPairwise: 0.2, fromFirst: { timbre: 0.3, movement: 0.01, space: 0.2 }, noise: 0.05 },
  }));

test('aggregates: shares, failure classes, latency median and p90, tokens, corrections', () => {
  const m = summarize(run, results([{ failed: true }, { retried: true }, { inWindow: false }, { latencyMs: 40000 }]));
  assert.deepEqual(m.successAfterRetry, { ok: 27, total: 28, share: 27 / 28 });
  assert.deepEqual(m.successFirstTry, { ok: 26, total: 28, share: 26 / 28 });
  assert.deepEqual(m.failureClasses, { timeout: 1 });
  assert.deepEqual(m.attemptFailures, { runaway: 1 });
  assert.deepEqual(m.loudnessInWindow, { ok: 26, total: 27, share: 26 / 27 });
  assert.deepEqual(m.latencyMs, { median: 8000, p90: 8000 });
  assert.deepEqual(m.tokens, { input: 2800, cachedInput: 2240, output: 280 }, 'the Variations; repeats are counted apart');
  assert.deepEqual(m.repeatTokens, { input: 700, cachedInput: 560, output: 70 });
  assert.deepEqual(m.corrections, { clamped: 27 });
  assert.deepEqual(m.language.it, { ok: 4, total: 4, share: 1 });
});

test('a run that meets every automatic bar is still pending on listening; the selectable bar passes', () => {
  const m = summarize(run, results());
  assert.equal(m.bars.default.verdict, 'pending');
  assert.deepEqual(m.bars.default.criteria.map((c) => c.status), ['pass', 'pass', 'pass', 'pending', 'pending', 'pass']);
  assert.equal(m.bars.selectable, 'pass');
});

test('one missed automatic criterion fails the default bar; one language below 95 % is enough', () => {
  const m = summarize(run, results([{ languageOk: false }]));
  assert.equal(m.bars.default.verdict, 'fail');
  assert.equal(m.bars.default.criteria[2]!.status, 'fail');
  assert.equal(m.bars.selectable, 'pass');
  assert.equal(summarize(run, results([], { latencyMs: 21000 })).bars.default.criteria[5]!.status, 'fail');
  assert.equal(summarize(run, results([], { failed: true })).bars.selectable, 'fail');
});

test('a partial or interrupted run is judged against no bar', () => {
  for (const info of [{ ...run, partial: true }, { ...run, complete: false }]) {
    const m = summarize(info, results());
    assert.equal(m.bars.default.verdict, 'not judged');
    assert.equal(m.bars.selectable, 'not judged');
  }
});

test('contract levers: directions against the noise floor, runaway, the retry, fallback and loudness', () => {
  const m = summarize(run, results([{ retried: true }]));
  assert.equal(m.distinctness.aboveNoise.ok, 7);
  assert.ok(Math.abs(m.distinctness.noiseFloor! - 0.05) < 1e-12);
  assert.ok(m.distinctness.directions.movement! < m.distinctness.noiseFloor!);
  const report = renderReport(run, m);
  assert.match(report, /movement.*does not clear the noise floor/);
  assert.match(report, /timbre.*clears the noise floor/);
  assert.match(report, /Runaway aborts: 1/);
  assert.match(report, /Schema-rejection fallback.*--unconstrained/);
  assert.match(report, /design intent.*not judged/i);
  assert.match(report, /Mid-tier vs cheap.*not judged/i);
  assert.match(report, /Loudness fallback.*not triggered/i);
  assert.match(renderReport(run, summarize(run, results([], { inWindow: false }))), /Loudness fallback.*\*\*triggered\*\*/i);
  const forced = { ...run, unconstrained: true };
  assert.match(renderReport(forced, summarize(forced, results())), /Schema-rejection fallback.*pass/);
});

test('the report names the run identity, shows both bars, and marks listening as pending', () => {
  const report = renderReport(run, summarize(run, results()));
  for (const part of ['some-model', 'c1-abc', 'Default bar', 'Selectable bar', 'blind listening (ticket 28)', 'not estimated']) assert.ok(report.includes(part), part);
});
