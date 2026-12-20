import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { effectiveDiffers, fromEngineValue, normalizeValue, paramValue, toEngineValue, withParam } from '../src/state/params.ts';
import { loadInit } from '../src/factory/factory.ts';

const spec = (id: string) => definition.params.find((p) => p.id === id)!;

test('paramValue reads dotted and indexed ids from a Patch', () => {
  const patch = loadInit().patch;
  assert.equal(paramValue(patch, 'filter.cutoff'), 12000);
  assert.equal(paramValue(patch, 'voice.mode'), 'poly');
  assert.equal(paramValue(patch, 'lfo1.sync'), false);
  assert.equal(paramValue(patch, 'mod[2].amount'), 0);
});

test('withParam copies only the path it changes and leaves the original alone', () => {
  const patch = loadInit().patch;
  const next = withParam(patch, 'mod[2].amount', 40);
  assert.equal(paramValue(next, 'mod[2].amount'), 40);
  assert.equal(paramValue(patch, 'mod[2].amount'), 0);
  assert.equal(next.engine.filter, patch.engine.filter, 'untouched branches are shared');
  assert.equal(next.engine.mod[1], patch.engine.mod[1]);
});

test('normalizeValue clamps and rounds per type, and refuses what is not a value', () => {
  assert.equal(normalizeValue(spec('filter.cutoff'), -5), 20);
  assert.equal(normalizeValue(spec('voice.bendRange'), 2.5), 3);
  assert.equal(normalizeValue(spec('voice.mode'), 'mono'), 'mono');
  assert.equal(normalizeValue(spec('voice.mode'), 'x'), undefined);
  assert.equal(normalizeValue(spec('filter.cutoff'), NaN), undefined);
  assert.equal(normalizeValue(spec('lfo1.sync'), 1), undefined);
  assert.equal(normalizeValue(spec('lfo1.sync'), true), true);
});

test('toEngineValue gives the core its numbers: enum index, bool 0/1', () => {
  assert.equal(toEngineValue(spec('voice.mode'), 'legato'), 2);
  assert.equal(toEngineValue(spec('lfo1.sync'), true), 1);
  assert.equal(toEngineValue(spec('filter.cutoff'), 440), 440);
});

test('fromEngineValue undoes toEngineValue', () => {
  assert.equal(fromEngineValue(spec('voice.mode'), 2), 'legato');
  assert.equal(fromEngineValue(spec('lfo1.sync'), 1), true);
  assert.equal(fromEngineValue(spec('filter.cutoff'), 440), 440);
});

test('effectiveDiffers ignores float noise but sees a real difference', () => {
  const cutoff = spec('filter.cutoff');
  assert.equal(effectiveDiffers(cutoff, 12000, 12000.001), false);
  assert.equal(effectiveDiffers(cutoff, 12000, 9000), true);
  assert.equal(effectiveDiffers(spec('voice.mode'), 'poly', 1), true);
  assert.equal(effectiveDiffers(spec('voice.mode'), 'mono', 1), false);
  assert.equal(effectiveDiffers(cutoff, 12000, undefined), false, 'no status yet: nothing to compare');
});
