import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyboardInput } from '../src/state/keyboardInput.ts';

test('defaults: octave 0, velocity 100, labels shown', () => {
  const input = createKeyboardInput({});
  assert.deepEqual(input.state, { octave: 0, velocity: 100, keyLabels: true });
});

test('the saved settings are the starting point', () => {
  const input = createKeyboardInput({ initial: { octave: 2, velocity: 64, keyLabels: false } });
  assert.deepEqual(input.state, { octave: 2, velocity: 64, keyLabels: false });
});

test('the octave is clamped to -4..+4 and each change is saved and published', () => {
  const saved: object[] = [];
  const input = createKeyboardInput({ onChange: (c) => saved.push(c) });
  const seen: number[] = [];
  input.subscribe((s) => seen.push(s.octave));
  input.shiftOctave(1);
  input.setOctave(99);
  input.shiftOctave(1); // already at the top: no change, nothing saved
  assert.equal(input.state.octave, 4);
  assert.deepEqual(seen, [1, 4]);
  assert.deepEqual(saved, [{ octave: 1 }, { octave: 4 }]);
  input.setOctave(-99);
  assert.equal(input.state.octave, -4);
});

test('velocity is a whole number 1..127', () => {
  const input = createKeyboardInput({});
  input.setVelocity(0);
  assert.equal(input.state.velocity, 1);
  input.setVelocity(300);
  assert.equal(input.state.velocity, 127);
  input.setVelocity(70.6);
  assert.equal(input.state.velocity, 71);
  input.setVelocity(Number.NaN);
  assert.equal(input.state.velocity, 71);
});

test('labels can be switched off', () => {
  const saved: object[] = [];
  const input = createKeyboardInput({ onChange: (c) => saved.push(c) });
  input.setKeyLabels(false);
  assert.equal(input.state.keyLabels, false);
  assert.deepEqual(saved, [{ keyLabels: false }]);
});
