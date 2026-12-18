import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assignOffset, removeTarget, renameMacro, setTargetAmount } from '../src/state/macros.ts';
import { loadInit } from '../src/factory/factory.ts';

const init = () => loadInit().patch;
const withTargets = (n: number) => {
  const ids = ['filter.cutoff', 'filter.resonance', 'fx.reverb.mix', 'fx.delay.mix', 'fx.chorus.mix', 'fx.drive.mix', 'noise.level', 'oscA.level', 'oscB.level'];
  let p = init();
  for (let i = 0; i < n; i++) {
    const r = assignOffset(p, 0, ids[i]!, 50, 0.2);
    assert.ok('patch' in r);
    p = r.patch;
  }
  return p;
};

test('a Macro offset is the movement of the parameter, in normalized space, as a percentage', () => {
  // filter.cutoff is log 20..20000 Hz: 12000 Hz sits at about 0.7, 20 * 1000^0.5 at exactly 0.5
  const r = assignOffset(init(), 1, 'fx.reverb.mix', 60, 20);
  assert.ok('patch' in r);
  assert.deepEqual(r.patch.macros[1].targets, [{ param: 'fx.reverb.mix', amount: 40 }]);
  const log = assignOffset(init(), 0, 'filter.cutoff', 20 * Math.pow(1000, 0.7), 20 * Math.pow(1000, 0.2));
  assert.ok('patch' in log);
  assert.ok(Math.abs(log.patch.macros[0].targets[0]!.amount - 50) < 0.01);
});

test('the base stays put: assigning changes only the Macro', () => {
  const before = init();
  const r = assignOffset(before, 0, 'fx.reverb.mix', 50, 0);
  assert.ok('patch' in r);
  assert.deepEqual(r.patch.engine, before.engine);
});

test('moving the same parameter again replaces its amount: a target is unique within a Macro', () => {
  let p = init();
  for (const moved of [30, 80, 10]) {
    const r = assignOffset(p, 0, 'fx.reverb.mix', moved, 0);
    assert.ok('patch' in r);
    p = r.patch;
  }
  assert.deepEqual(p.macros[0].targets, [{ param: 'fx.reverb.mix', amount: 10 }]);
});

test('two Macros may target the same parameter', () => {
  const a = assignOffset(init(), 0, 'fx.reverb.mix', 30, 0);
  assert.ok('patch' in a);
  const b = assignOffset(a.patch, 1, 'fx.reverb.mix', 20, 0);
  assert.ok('patch' in b);
  assert.equal(b.patch.macros[0].targets.length, 1);
  assert.equal(b.patch.macros[1].targets.length, 1);
});

test('a Macro has at most 8 targets; a 9th is refused and the 8 are untouched, but an existing one can still change', () => {
  const full = withTargets(8);
  assert.equal(full.macros[0].targets.length, 8);
  const ninth = assignOffset(full, 0, 'oscB.level', 50, 0);
  assert.deepEqual(ninth, { refused: 'full' });
  const again = assignOffset(full, 0, 'filter.cutoff', 100, 0);
  assert.ok('patch' in again);
  assert.equal(again.patch.macros[0].targets.length, 8);
});

test('only float parameters can be targets', () => {
  assert.deepEqual(assignOffset(init(), 0, 'voice.mode', 'mono', 'poly'), { refused: 'not-float' });
  assert.deepEqual(assignOffset(init(), 0, 'voice.bendRange', 5, 2), { refused: 'not-float' });
  assert.deepEqual(assignOffset(init(), 0, 'lfo1.sync', true, false), { refused: 'not-float' });
  assert.deepEqual(assignOffset(init(), 0, 'nonsense', 1, 0), { refused: 'not-float' });
  assert.deepEqual(assignOffset(init(), 9, 'fx.reverb.mix', 1, 0), { refused: 'no-macro' });
});

test('a movement that comes back to the base adds nothing, and the offset is capped at +-100 %', () => {
  const same = assignOffset(init(), 0, 'fx.reverb.mix', 0, 0);
  assert.ok('patch' in same);
  assert.deepEqual(same.patch.macros[0].targets, []);
  const x = assignOffset(init(), 0, 'filter.cutoff', 20000, 20);
  assert.ok('patch' in x);
  assert.equal(x.patch.macros[0].targets[0]!.amount, 100);
});

test('amounts are bipolar and clamped to -100..+100', () => {
  const p = withTargets(1);
  assert.equal(setTargetAmount(p, 0, 'filter.cutoff', -250).macros[0].targets[0]!.amount, -100);
  assert.equal(setTargetAmount(p, 0, 'filter.cutoff', 250).macros[0].targets[0]!.amount, 100);
  assert.equal(setTargetAmount(p, 0, 'filter.cutoff', Number.NaN), p);
  assert.equal(setTargetAmount(p, 0, 'fx.reverb.mix', 10), p, 'an amount edit never adds a target');
});

test('removing a target leaves the others, in order', () => {
  const p = withTargets(3);
  const q = removeTarget(p, 0, 'filter.resonance');
  assert.deepEqual(q.macros[0].targets.map((t: { param: string }) => t.param), ['filter.cutoff', 'fx.reverb.mix']);
  assert.equal(removeTarget(q, 0, 'filter.resonance'), q);
});

test('a name is cut to 24 characters, counted as code points; empty means "Macro n"', () => {
  const p = renameMacro(init(), 2, 'x'.repeat(30));
  assert.equal(p.macros[2].name, 'x'.repeat(24));
  assert.equal(renameMacro(init(), 0, '🐿'.repeat(30)).macros[0].name, '🐿'.repeat(24));
  assert.equal(renameMacro(p, 2, '').macros[2].name, '');
  assert.equal(renameMacro(p, 7, 'x'), p);
});

test('edits copy only what changes: the other Macros are shared', () => {
  const p = init();
  const q = renameMacro(p, 1, 'Wind');
  assert.equal(q.macros[0], p.macros[0]);
  assert.equal(q.engine, p.engine);
});
