// The distance in normalized space (docs/testing.md, Contract levers, Directions): the mean absolute difference over
// the normalized `float` parameters, plus the fraction of differing enum values. Expected values are worked by hand.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch } from '@llm-synth/schema';
import { patchDistance } from '../src/distance.ts';
import { withParam } from '../../web/src/state/params.ts';

const init = initPatch(definition);
const floats = definition.params.filter((p) => p.type === 'float').length;
const enums = definition.params.filter((p) => p.type === 'enum').length;
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('a Patch is at distance 0 from itself', () => near(patchDistance(init, init), 0));

test('a float counts by how far it moved along its own curve', () => {
  // filter.cutoff is logarithmic: the two ends of its range are a whole unit apart, their geometric mean half a unit.
  const spec = definition.params.find((p) => p.id === 'filter.cutoff')!;
  assert.ok(spec.type === 'float' && spec.curve === 'log');
  const low = withParam(init, 'filter.cutoff', spec.min);
  near(patchDistance(low, withParam(init, 'filter.cutoff', spec.max)), 1 / floats);
  near(patchDistance(low, withParam(init, 'filter.cutoff', Math.sqrt(spec.min * spec.max))), 0.5 / floats);
});

test('a differing enum counts as one of the enums; names, Macros and int parameters do not count', () => {
  near(patchDistance(init, withParam(init, 'oscA.table', 'choir')), 1 / enums);
  near(patchDistance(init, { ...withParam(init, 'oscA.octave', 2), name: 'Other', tempo: 200 }), 0);
});
