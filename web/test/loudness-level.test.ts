// The level correction: window edges, a Patch already inside (untouched), a Patch beyond the `voice.level` range
// (reported, not looped), the peak cap, a failed measurement, and the meter's queue and budget.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadInit } from '../src/factory/factory.ts';
import { LEVEL_PEAK_CAP_DBTP, correctLevel, inWindow } from '../src/loudness/level.ts';
import type { Measure } from '../src/loudness/level.ts';
import { createLevelling } from '../src/loudness/meter.ts';
import type { PatchJson } from '@otomancer/schema';

const patchAt = (level: number): PatchJson => {
  const p = structuredClone(loadInit().patch);
  p.engine.voice.level = level;
  return p;
};

/** A "synth" whose loudness is the level plus an offset, with a peak 10 dB above its loudness; counts its renders. */
function linear(offset: number, peakAbove = 10) {
  const calls: number[] = [];
  const measure: Measure = async (p) => {
    calls.push(p.engine.voice.level);
    const lufs = p.engine.voice.level + offset;
    return { lufs, truePeakDbtp: lufs + peakAbove, nonFinite: 0 };
  };
  return { calls, measure };
}

test('the window is −18 ± 6 LUFS, edges included', () => {
  assert.equal(inWindow(-24), true);
  assert.equal(inWindow(-12), true);
  assert.equal(inWindow(-24.01), false);
  assert.equal(inWindow(-12.01), true);
  assert.equal(inWindow(-11.99), false);
  assert.equal(inWindow(null), false);
});

test('a Patch inside the window is returned as it is, after one measurement', async () => {
  for (const lufs of [-24, -18, -12]) {
    const { calls, measure } = linear(lufs - -14);
    const p = patchAt(-14);
    const r = await correctLevel(p, measure);
    assert.equal(r.patch, p);
    assert.equal(r.correction, null);
    assert.equal(calls.length, 1);
  }
});

test('a Patch just outside the window is levelled to −18 with voice.level only, and the entry has before and after', async () => {
  const { calls, measure } = linear(-12); // level −14 → −26 LUFS
  const p = patchAt(-14);
  const r = await correctLevel(p, measure);
  assert.equal(r.patch.engine.voice.level, -6);
  assert.notEqual(r.patch, p, 'the input is not mutated');
  assert.equal(p.engine.voice.level, -14);
  assert.deepEqual({ ...r.patch, engine: { ...r.patch.engine, voice: { ...r.patch.engine.voice, level: -14 } } }, p);
  assert.deepEqual(r.correction, { kind: 'levelled', path: 'engine.voice.level', from: -26, to: -18, level: { from: -14, to: -6 } });
  assert.deepEqual(calls, [-14, -6], 'one measurement before, one after, no loop');
});

test('a Patch that is too loud is lowered', async () => {
  const { measure } = linear(0); // level −4 → −4 LUFS
  const r = await correctLevel(patchAt(-4), measure);
  assert.equal(r.patch.engine.voice.level, -18);
  assert.equal(r.correction?.to, -18);
});

test('beyond the range of voice.level: it goes as far as it can, is reported still outside, and is not looped', async () => {
  const { calls, measure } = linear(-40); // level −14 → −54 LUFS; +6 is the most, giving −34
  const r = await correctLevel(patchAt(-14), measure);
  assert.equal(r.patch.engine.voice.level, 6);
  assert.deepEqual(r.correction, { kind: 'levelled', path: 'engine.voice.level', from: -54, to: -34, level: { from: -14, to: 6 } });
  assert.equal(inWindow(r.correction!.to as number), false);
  assert.equal(calls.length, 2);
});

test('already at the end of the range: no change and no second render, but the entry says it is outside', async () => {
  const { calls, measure } = linear(-40);
  const p = patchAt(6);
  const r = await correctLevel(p, measure);
  assert.equal(r.patch, p);
  assert.deepEqual(r.correction, { kind: 'levelled', path: 'engine.voice.level', from: -34, to: -34, level: { from: 6, to: 6 } });
  assert.equal(calls.length, 1);
});

test('raising stops at the true-peak cap, so the Patch does not get close to clipping', async () => {
  const { measure } = linear(-12, 24.5); // −26 LUFS with a peak of −1.5 dBTP: only 0.5 dB of room
  const r = await correctLevel(patchAt(-14), measure);
  assert.equal(r.patch.engine.voice.level, -13.5);
  assert.ok((r.correction!.to as number) + 24.5 <= LEVEL_PEAK_CAP_DBTP + 1e-9);
});

test('lowering is not held back by the peak', async () => {
  const { measure } = linear(0, 2); // −4 LUFS, peak −2 dBTP
  const r = await correctLevel(patchAt(-4), measure);
  assert.equal(r.patch.engine.voice.level, -18);
});

test('a silent or failed measurement leaves the Patch as it is', async () => {
  const p = patchAt(-14);
  for (const measure of [async () => null, async () => ({ lufs: null, truePeakDbtp: null, nonFinite: 0 }), async (): Promise<never> => { throw new Error('no core'); }] as Measure[]) {
    const r = await correctLevel(p, measure);
    assert.equal(r.patch, p);
    assert.equal(r.correction, null);
  }
  // The measurement after the change fails: the original is kept.
  let n = 0;
  const r = await correctLevel(p, async () => (++n === 1 ? { lufs: -30, truePeakDbtp: -20, nonFinite: 0 } : null));
  assert.equal(r.patch, p);
  assert.equal(r.correction, null);
});

test('the meter takes its Patches one at a time and gives up on a measurement that runs out of time', async () => {
  const order: string[] = [];
  const slow = createLevelling({
    loadModule: async () => ({}) as WebAssembly.Module,
    measure: async (_m, p, pause) => {
      order.push(`start ${p.name}`);
      await pause();
      await new Promise((r) => setTimeout(r, 5));
      order.push(`end ${p.name}`);
      return { lufs: -30, truePeakDbtp: -20, nonFinite: 0 };
    },
  });
  const a = { ...patchAt(-14), name: 'a' };
  const b = { ...patchAt(-14), name: 'b' };
  const [ra, rb] = await Promise.all([slow(a), slow(b)]);
  assert.equal(ra.correction !== null && rb.correction !== null, true);
  assert.deepEqual(order.slice(0, 2), ['start a', 'end a'], 'b does not start before a has finished');

  const stuck = createLevelling({
    loadModule: async () => ({}) as WebAssembly.Module,
    budgetMs: 10,
    measure: async (_m, _p, pause) => {
      for (;;) await pause();
    },
  });
  const r = await stuck(a);
  assert.equal(r.patch, a);
  assert.equal(r.correction, null);

  const broken = createLevelling({ loadModule: async () => Promise.reject(new Error('offline')) });
  assert.equal((await broken(a)).correction, null);
});
