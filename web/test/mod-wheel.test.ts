import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createModWheel } from '../src/state/modWheel.ts';

function setup() {
  const sent: number[] = [];
  const wheel = createModWheel({ modWheel: (v) => sent.push(v) });
  const seen: number[] = [];
  wheel.subscribe((v) => seen.push(v));
  return { wheel, sent, seen };
}

test('the on-screen wheel and CC 1 are one value: each move reaches the engine and whoever shows it', () => {
  const { wheel, sent, seen } = setup();
  wheel.set(0.5);
  wheel.set(2);
  wheel.set(Number.NaN);
  assert.equal(wheel.value, 1);
  assert.deepEqual(sent, [0.5, 1]);
  assert.deepEqual(seen, [0.5, 1]);
});

test('a restarted engine is sent the position the wheel is at', () => {
  const { wheel, sent } = setup();
  wheel.set(0.25);
  wheel.resync();
  assert.deepEqual(sent, [0.25, 0.25]);
});
