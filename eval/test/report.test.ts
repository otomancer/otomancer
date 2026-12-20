// Aggregation, the model bars and the contract levers (docs/testing.md), on hand-made results with known answers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MODEL } from '../../web/src/providers/models.ts';
import type { Listening } from '../src/listening.ts';
import { summarize } from '../src/metrics.ts';
import { renderReport } from '../src/report.ts';
import type { PromptResult, RunInfo, VariationMetrics } from '../src/types.ts';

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
  /** The app's level correction brought it into the window from −30 LUFS. */
  levelled?: boolean;
}

function variation(i: number, s: Spec = {}): VariationMetrics {
  const base = { variation: i + 1, direction: ['faithful', 'timbre', 'movement', 'space'][i]!, attemptFailures: s.retried ? (['runaway'] as const) : ([] as const), retries: s.retried ? 1 : 0, unconstrained: false, corrections: ['clamped'] as const, usage, latencyMs: s.latencyMs ?? 8000, costEstimate: null };
  if (s.failed) return { ...base, outcome: 'failed', failure: 'timeout', corrections: [] };
  return {
    ...base,
    outcome: 'ok',
    id: `p_v${i + 1}`,
    render: { lufs: s.inWindow === false ? -30 : -18, truePeakDbtp: -3, nonFinite: 0, checks: { nonSilent: true, noClipping: true, noNaN: true, inWindow: s.inWindow !== false } },
    level: s.levelled ? { lufsBefore: -30, lufsAfter: -18, levelBefore: -14, levelAfter: -2 } : null,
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

const heard = (over: Partial<Listening> = {}): Listening => ({
  rated: 35,
  items: 35,
  complete: true,
  usable: { ok: 20, total: 28, share: 20 / 28 },
  fit: { model: 4, baseline: 3, generations: 7 },
  refinementFit: { model: null, baseline: null, generations: 0 },
  distinct: { ok: 6, total: 7, share: 6 / 7 },
  distinctAsked: 7,
  distinctAnswered: 7,
  baseline: { candidates: 24, required: 24 },
  ...over,
});

test('with the listening scores the default bar is decided, and never passed without a baseline or with items unscored', () => {
  const verdict = (over: Partial<Listening> = {}) => summarize(run, results(), heard(over)).bars.default.verdict;
  assert.equal(verdict(), 'pass');
  // Exactly half a point above the baseline is enough; less is not.
  assert.equal(verdict({ fit: { model: 3.5, baseline: 3, generations: 7 } }), 'pass');
  assert.equal(verdict({ fit: { model: 3.4, baseline: 3, generations: 7 } }), 'fail');
  assert.equal(verdict({ usable: { ok: 16, total: 28, share: 16 / 28 } }), 'fail');
  assert.equal(verdict({ baseline: { candidates: 23, required: 24 } }), 'pending');
  assert.equal(verdict({ rated: 34, complete: false }), 'pending');
  assert.match(renderReport(run, summarize(run, results(), heard())), /Clearly distinct by ear: 85\.7 % \(6\/7\) of Generations, pass/);
  assert.match(renderReport(run, summarize(run, results(), heard({ distinct: { ok: 5, total: 7, share: 5 / 7 } }))), /Clearly distinct by ear.*fail/);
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
  const onDefault = { ...run, identity: { ...run.identity, model: DEFAULT_MODEL.openai } };
  const m = summarize(onDefault, results([{ retried: true }]));
  assert.equal(m.distinctness.aboveNoise.ok, 7);
  assert.ok(Math.abs(m.distinctness.noiseFloor! - 0.05) < 1e-12);
  assert.ok(m.distinctness.directions.movement!.distance < m.distinctness.directions.movement!.noiseFloor!);
  const report = renderReport(onDefault, m);
  assert.match(report, /movement.*does not clear the noise floor/);
  assert.match(report, /timbre.*clears the noise floor/);
  assert.match(report, /Runaway aborts: 1/);
  assert.match(report, /Schema-rejection fallback.*--unconstrained/);
  assert.match(report, /design intent.*not judged/i);
  assert.match(report, /Mid-tier vs cheap.*not judged/i);
  assert.match(report, /Loudness correction.*not needed/i);
  assert.match(renderReport(onDefault, summarize(onDefault, results([], { inWindow: false }))), /Loudness correction.*100\.0 % outside the window without it.*100\.0 % outside the window with the correction/i);
  const forced = { ...onDefault, unconstrained: true };
  assert.match(renderReport(forced, summarize(forced, results())), /Schema-rejection fallback.*pass/);
});

test('the report names the run identity, shows both bars, and marks listening as pending', () => {
  const report = renderReport(run, summarize(run, results()));
  for (const part of ['some-model', 'c1-abc', 'Default bar', 'Selectable bar', 'blind listening (pnpm eval:listen)', 'not estimated']) assert.ok(report.includes(part), part);
});

test('the loudness and fallback levers are the default model\'s alone', () => {
  const report = renderReport(run, summarize(run, results([], { inWindow: false })));
  assert.match(report, /Loudness correction: not judged.*default model.*100\.0 % outside/);
  assert.doesNotMatch(report, /not needed/);
  const forced = { ...run, unconstrained: true };
  assert.match(renderReport(forced, summarize(forced, results())), /Schema-rejection fallback: not judged.*default model/);
});

test('no lever gets a verdict from a partial or interrupted run', () => {
  const onDefault = { ...run, identity: { ...run.identity, model: DEFAULT_MODEL.openai } };
  for (const info of [{ ...onDefault, partial: true }, { ...onDefault, complete: false }, { ...onDefault, partial: true, unconstrained: true }]) {
    const m = summarize(info, results([], { inWindow: false }));
    const report = renderReport(info, m);
    assert.doesNotMatch(report, /clears the noise floor|does not clear|replace it|not needed|: pass|: fail|reaches the bar/);
    assert.ok(m.bars.default.criteria.every((c) => c.status === 'not judged'));
  }
});

test('a forced unconstrained run gets no Default bar verdict; the selectable bar is still judged', () => {
  const m = summarize({ ...run, unconstrained: true }, results());
  assert.equal(m.bars.default.verdict, 'not judged');
  assert.ok(m.bars.default.criteria.every((c) => c.status === 'not judged'));
  assert.equal(m.bars.selectable, 'pass');
  assert.doesNotMatch(renderReport({ ...run, unconstrained: true }, m), /reaches the bar|does not reach/);
});

test('direction means and their noise floor are taken over the same Generations', () => {
  const [a, b, ...rest] = results();
  // The first Generation has no floor (its repeat failed): its distances must not be held against the others' floor.
  const mixed = [{ ...a!, distinctness: { meanPairwise: 9, fromFirst: { timbre: 9 }, noise: null } }, { ...b!, distinctness: { meanPairwise: 0.2, fromFirst: { timbre: 0.04 }, noise: 0.05 } }];
  const { distinctness } = summarize(run, mixed);
  assert.deepEqual(distinctness.directions.timbre, { distance: 0.04, noiseFloor: 0.05, generations: 1 });
  assert.equal(distinctness.meanPairwise, 0.2);
  assert.equal(distinctness.noiseFloor, 0.05);
  assert.equal(rest.length, 5);
});

test('loudness is reported with and without the level correction, and the verdict uses the corrected figure', () => {
  const onDefault = { ...run, identity: { ...run.identity, model: DEFAULT_MODEL.openai } };
  const m = summarize(onDefault, results([], { levelled: true }));
  assert.equal(m.loudnessInWindow.share, 1);
  assert.equal(m.loudnessUncorrected.share, 0);
  assert.equal(m.levelled.share, 1);
  assert.equal(m.bars.default.criteria.find((c) => c.name === 'loudness in window')!.status, 'pass');
  const report = renderReport(onDefault, m);
  assert.match(report, /Loudness correction.*100\.0 % outside the window without it.*the correction changed 100\.0 %.*0\.0 % outside the window with the correction.*is needed/s);
  assert.match(report, /with the level correction \| 100\.0 %/);
  assert.match(report, /without it .*\| 0\.0 %/);
});
