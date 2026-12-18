import { test } from 'node:test';
import assert from 'node:assert/strict';
import { velocityFromClick } from '../src/ui/velocity.ts';

test('a click at the bottom of a key is the hardest, at the top the softest', () => {
  assert.equal(velocityFromClick(100, 100), 127);
  assert.equal(velocityFromClick(0, 100), 20);
});

test('velocity grows monotonically with click height', () => {
  let previous = 0;
  for (let y = 0; y <= 100; y += 5) {
    const v = velocityFromClick(y, 100);
    assert.ok(v >= previous, `y=${y}`);
    previous = v;
  }
  assert.equal(velocityFromClick(50, 100), 74); // halfway: 20 + 107 / 2, rounded
});

test('clicks outside the key and degenerate sizes stay in the MIDI range', () => {
  assert.equal(velocityFromClick(-30, 100), 20);
  assert.equal(velocityFromClick(500, 100), 127);
  assert.equal(velocityFromClick(10, 0), 127);
  assert.equal(velocityFromClick(Number.NaN, 100), 127);
});
