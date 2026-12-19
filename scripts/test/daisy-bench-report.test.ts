// The acceptance script on SYNTHETIC serial captures. The numbers below are invented to exercise the parser and the two
// checks; none of them is, or resembles, a measurement on a Daisy Seed3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, formatEvaluation, parseReport } from '../daisy-bench/report.ts';

const SYNTHETIC_CAPTURE = (over: { v8?: number; initMs?: number; fw?: string; done?: boolean; peak?: number } = {}): string =>
  [
    'some unrelated log line',
    'LLMBENCH 1 fw=' + (over.fw ?? 'daisy') + ' patch=factory:synthetic inputs=0xdeadbeef',
    'CONFIG sr=48000 block=48 voices=8 reverb_lines=8 cpu_hz=480000000 overhead=7',
    'SCRIPT notes=8 measure_from=72000 until=240000',
    `WAVETABLE init_ms=${over.initMs ?? 2000} init_cycles=960000000`,
    'RUN name=voices-0 notes=0 blocks=3500 cps100=100000 max_block=5000 min_block=4000 peak=0 sum=0x00000001',
    'RUN name=voices-1 notes=1 blocks=3500 cps100=150000 max_block=8000 min_block=7000 peak=1 sum=0x00000002',
    'RUN name=voices-2 notes=2 blocks=3500 cps100=200000 max_block=9000 min_block=8000 peak=2 sum=0x00000003',
    'RUN name=voices-4 notes=4 blocks=3500 cps100=300000 max_block=9000 min_block=8000 peak=4 sum=0x00000004',
    `RUN name=voices-8 notes=8 blocks=3500 cps100=${(over.v8 ?? 600000)} max_block=${over.v8 ? over.v8 * 0.48 : 300000} min_block=20000 peak=${over.peak ?? 8} sum=0x00000005`,
    'RUN name=fx-only notes=0 blocks=3500 cps100=80000 max_block=4000 min_block=3000 peak=0 sum=0x00000006',
    ...(over.done === false ? [] : ['DONE']),
  ].join('\r\n');

test('a synthetic report within both figures is accepted, with per-module costs derived from the runs', () => {
  const r = parseReport(SYNTHETIC_CAPTURE());
  assert.equal(r.patch, 'factory:synthetic');
  assert.equal(r.runs['voices-8']!.cyclesPerSample, 6000);
  const e = evaluate(r);
  assert.equal(e.accepted, true);
  assert.equal(e.budgetPerSample, 10000);
  assert.equal(e.limitPerSample, 7000);
  const m = Object.fromEntries(e.modules.map((x) => [x.name, x.cyclesPerSample]));
  assert.equal(m['effects chain'], 800);
  assert.equal(m['one voice'], (6000 - 1500) / 7);
  assert.equal(m['8 voices'], 5000);
  assert.match(formatEvaluation(r, e), /ACCEPTED/);
});

test('over 70 % of the budget fails, at the boundary and beyond', () => {
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ v8: 700000 }))).accepted, true); // exactly 7000: at the limit
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ v8: 700100 }))).accepted, false);
  const e = evaluate(parseReport(SYNTHETIC_CAPTURE({ v8: 900000 })));
  assert.equal(e.accepted, false);
  assert.match(e.checks.find((c) => !c.ok)!.name, /70 %/);
});

test('wavetable generation over 3 s fails, exactly 3 s passes', () => {
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ initMs: 3000 }))).accepted, true);
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ initMs: 3001 }))).accepted, false);
});

test('a cut-off capture, a firmware ERROR, a host capture, or fewer than 8 sounding voices are not acceptance', () => {
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ done: false }))).accepted, false);
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ fw: 'host' }))).accepted, false);
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ fw: 'host' })), { allowHost: true }).accepted, true);
  assert.equal(evaluate(parseReport(SYNTHETIC_CAPTURE({ peak: 6 }))).accepted, false);
  const withError = parseReport(SYNTHETIC_CAPTURE().replace('DONE', 'ERROR the core rejected the Patch (code -1)'));
  assert.equal(evaluate(withError).accepted, false);
  assert.deepEqual(withError.errors, ['the core rejected the Patch (code -1)']);
});

test('the last report of a capture wins, and a capture without a report throws', () => {
  const twice = SYNTHETIC_CAPTURE({ v8: 900000 }) + '\n' + SYNTHETIC_CAPTURE();
  assert.equal(parseReport(twice).runs['voices-8']!.cyclesPerSample, 6000);
  assert.throws(() => parseReport('hello\nworld'), /LLMBENCH/);
});

test('a worst block over the whole budget is a warning, not a failure', () => {
  const r = parseReport(SYNTHETIC_CAPTURE().replace('max_block=300000', 'max_block=600000'));
  const e = evaluate(r);
  assert.equal(e.accepted, true);
  assert.match(e.warnings.join('\n'), /underrun/);
});
