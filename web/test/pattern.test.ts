import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadInit } from '../src/factory/factory.ts';
import {
  addChordInterval,
  removeChordInterval,
  setChordInterval,
  setPatternField,
  setStepCount,
  setStepValue,
  setTempo,
} from '../src/state/pattern.ts';

const init = () => loadInit().patch;

test('tempo is clamped to 40..240 BPM and a non-number changes nothing', () => {
  const p = init();
  assert.equal(setTempo(p, 500).tempo, 240);
  assert.equal(setTempo(p, 10).tempo, 40);
  assert.equal(setTempo(p, 97.5).tempo, 97.5);
  assert.equal(setTempo(p, Number.NaN), p);
});

test('pattern fields are normalized: ints rounded and clamped, enums checked', () => {
  const p = init();
  assert.equal(setPatternField(p, 'root', 200).pattern.root, 96);
  assert.equal(setPatternField(p, 'root', 30.4).pattern.root, 30);
  assert.equal(setPatternField(p, 'octaves', 9).pattern.octaves, 4);
  assert.equal(setPatternField(p, 'swing', 120).pattern.swing, 100);
  assert.equal(setPatternField(p, 'mode', 'arp').pattern.mode, 'arp');
  assert.equal(setPatternField(p, 'order', 'up-down').pattern.order, 'up-down');
  assert.equal(setPatternField(p, 'division', '1/8D').pattern.division, '1/8D');
  assert.equal(setPatternField(p, 'mode', 'bogus'), p, 'an unknown enum value is refused');
  assert.equal(setPatternField(p, 'division', '2/1'), p, 'a Pattern division stops at 1/1');
  assert.equal(p.pattern.mode, 'off', 'the original is untouched');
});

test('the chord keeps 1 to 6 unique intervals of 0..24', () => {
  let p = init();
  assert.deepEqual(p.pattern.chord, [0]);
  assert.equal(removeChordInterval(p, 0), p, 'the last interval cannot be removed');
  p = addChordInterval(p);
  p = addChordInterval(p);
  assert.equal(new Set(p.pattern.chord).size, 3);
  assert.equal(p.pattern.chord.length, 3);
  assert.equal(setChordInterval(p, 1, p.pattern.chord[2]), p, 'a duplicate is refused');
  assert.deepEqual(setChordInterval(p, 1, 99).pattern.chord[1], 24);
  assert.equal(setChordInterval(p, 1, -3), p, "clamped to 0, which the first interval already has");
  while (p.pattern.chord.length < 6) p = addChordInterval(p);
  assert.equal(addChordInterval(p), p, 'at most 6');
  assert.equal(new Set(p.pattern.chord).size, 6);
  assert.equal(removeChordInterval(p, 0).pattern.chord.length, 5);
});

test('the step count runs 1..16, new steps are default steps, and shrinking keeps the first steps', () => {
  let p = setStepValue(init(), 0, 'velocity', 40);
  p = setStepCount(p, 4);
  assert.equal(p.pattern.steps.length, 4);
  assert.deepEqual(p.pattern.steps[3], { offset: 0, velocity: 100, gate: 50, probability: 100 });
  assert.equal(p.pattern.steps[0].velocity, 40);
  assert.equal(setStepCount(p, 99).pattern.steps.length, 16);
  assert.equal(setStepCount(p, 0).pattern.steps.length, 1);
  p = setStepCount(p, 2);
  assert.equal(p.pattern.steps.length, 2);
  assert.equal(setStepCount(p, 2), p, 'no change, no new Patch');
});

test('lane values are clamped per lane; offset is an integer', () => {
  const p = setStepCount(init(), 3);
  assert.equal(setStepValue(p, 1, 'velocity', 150).pattern.steps[1].velocity, 100);
  assert.equal(setStepValue(p, 1, 'velocity', 0).pattern.steps[1].velocity, 0);
  assert.equal(setStepValue(p, 1, 'gate', 0).pattern.steps[1].gate, 1);
  assert.equal(setStepValue(p, 1, 'gate', 500).pattern.steps[1].gate, 200);
  assert.equal(setStepValue(p, 2, 'probability', -5).pattern.steps[2].probability, 0);
  assert.equal(setStepValue(p, 2, 'offset', 7.6).pattern.steps[2].offset, 8);
  assert.equal(setStepValue(p, 2, 'offset', -40).pattern.steps[2].offset, -24);
  assert.equal(setStepValue(p, 9, 'gate', 10), p, 'no such step');
  assert.equal(p.pattern.steps[2].offset, 0, 'the original is untouched');
});
