import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearBinding, defaultBindings, isReservedCc, learnBinding, sanitizeBindings, targetOfCc } from '../src/state/midiBindings.ts';

test('the default map is CC 16-19 for Macros 1-4 and CC 20 for the Morph position', () => {
  assert.deepEqual(defaultBindings(), [16, 17, 18, 19, 20]);
});

test('learning binds the CC to the target and replaces its old CC', () => {
  const r = learnBinding([16, 17, 18, 19, 20], 1, 74);
  assert.deepEqual(r, { bindings: [16, 74, 18, 19, 20], moved: null });
  assert.equal(targetOfCc(r.bindings, 74), 1);
  assert.equal(targetOfCc(r.bindings, 17), null);
});

test('learning a CC that is bound elsewhere moves it, leaving the other target unbound', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 3, 16), { bindings: [null, 17, 18, 16, 20], moved: { from: 0 } });
});

test('learning the CC a target already has changes nothing', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 2, 18), { bindings: [16, 17, 18, 19, 20], moved: null });
});

test('CC 1, 64 and 120-127 are reserved and refused; 0..119 otherwise are fine', () => {
  for (const cc of [1, 64, 120, 123, 127]) {
    assert.equal(isReservedCc(cc), true);
    assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 0, cc), { refused: 'reserved' });
  }
  assert.equal(isReservedCc(0), false);
  assert.equal(isReservedCc(119), false);
});

test('a bad target is refused', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 5, 30), { refused: 'no-target' });
});

test('clearing leaves one target unbound', () => {
  assert.deepEqual(clearBinding([16, 17, 18, 19, 20], 2), [16, 17, null, 19, 20]);
});

test('stored bindings are sanitized: wrong shape gives defaults, bad or duplicate or reserved CCs are dropped', () => {
  assert.deepEqual(sanitizeBindings(undefined), [16, 17, 18, 19, 20]);
  assert.deepEqual(sanitizeBindings('x'), [16, 17, 18, 19, 20]);
  assert.deepEqual(sanitizeBindings([null, 30, 30, 1, 40]), [null, 30, null, null, 40]);
  assert.deepEqual(sanitizeBindings([5, 2.5, 200, -1, 6]), [5, null, null, null, 6]);
  assert.deepEqual(sanitizeBindings([1, 2]), [null, 2, null, null, null]);
});

test('the Morph position can be learned like a Macro', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 4, 74), { bindings: [16, 17, 18, 19, 74], moved: null });
  assert.deepEqual(learnBinding([16, 17, 18, 19, 20], 4, 16), { bindings: [null, 17, 18, 19, 16], moved: { from: 0 } });
});

test('bindings saved before Morph existed (four entries) gain the default CC 20 for it, unless that CC is taken', () => {
  assert.deepEqual(sanitizeBindings([16, 17, 18, 19]), [16, 17, 18, 19, 20]);
  assert.deepEqual(sanitizeBindings([null, 30, 20, 19]), [null, 30, 20, 19, null]);
});
