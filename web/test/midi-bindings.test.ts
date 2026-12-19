import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearBinding, defaultBindings, isReservedCc, learnBinding, sanitizeBindings, targetOfCc } from '../src/state/midiBindings.ts';

test('the default map is CC 16-19 for Macros 1-4', () => {
  assert.deepEqual(defaultBindings(), [16, 17, 18, 19]);
});

test('learning binds the CC to the target and replaces its old CC', () => {
  const r = learnBinding([16, 17, 18, 19], 1, 74);
  assert.deepEqual(r, { bindings: [16, 74, 18, 19], moved: null });
  assert.equal(targetOfCc(r.bindings, 74), 1);
  assert.equal(targetOfCc(r.bindings, 17), null);
});

test('learning a CC that is bound elsewhere moves it, leaving the other target unbound', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19], 3, 16), { bindings: [null, 17, 18, 16], moved: { from: 0 } });
});

test('learning the CC a target already has changes nothing', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19], 2, 18), { bindings: [16, 17, 18, 19], moved: null });
});

test('CC 1, 64 and 120-127 are reserved and refused; 0..119 otherwise are fine', () => {
  for (const cc of [1, 64, 120, 123, 127]) {
    assert.equal(isReservedCc(cc), true);
    assert.deepEqual(learnBinding([16, 17, 18, 19], 0, cc), { refused: 'reserved' });
  }
  assert.equal(isReservedCc(0), false);
  assert.equal(isReservedCc(119), false);
});

test('a bad target is refused', () => {
  assert.deepEqual(learnBinding([16, 17, 18, 19], 4, 30), { refused: 'no-target' });
});

test('clearing leaves one target unbound', () => {
  assert.deepEqual(clearBinding([16, 17, 18, 19], 2), [16, 17, null, 19]);
});

test('stored bindings are sanitized: wrong shape gives defaults, bad or duplicate or reserved CCs are dropped', () => {
  assert.deepEqual(sanitizeBindings(undefined), [16, 17, 18, 19]);
  assert.deepEqual(sanitizeBindings('x'), [16, 17, 18, 19]);
  assert.deepEqual(sanitizeBindings([null, 30, 30, 1]), [null, 30, null, null]);
  assert.deepEqual(sanitizeBindings([5, 2.5, 200, -1]), [5, null, null, null]);
  assert.deepEqual(sanitizeBindings([1, 2]), [null, 2, null, null]);
});
