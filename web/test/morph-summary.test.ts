import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch } from '@llm-synth/schema';
import { summarizeMorph } from '../src/state/morphSummary.ts';

const base = () => structuredClone(initPatch(definition));

test('identical Patches: nothing glides, nothing switches, the Pattern stays', () => {
  assert.deepEqual(summarizeMorph(definition, base(), base()), { gliding: 0, switching: [], patternSwitches: false });
});

test('floats glide, ints, enums and booleans switch at 50 %, and the tempo glides', () => {
  const a = base();
  const b = base();
  b.engine.filter.cutoff = 500;
  b.engine.oscA.level = 10;
  b.engine.oscA.table = 'bell';
  b.engine.voice.bendRange = 5;
  b.engine.lfo1.sync = true;
  b.tempo = 90;
  assert.deepEqual(summarizeMorph(definition, a, b), { gliding: 3, switching: ['voice.bendRange', 'oscA.table', 'lfo1.sync'], patternSwitches: false });
});

test('a modulation slot with the same routing glides; a different routing is one switching slot that fades through zero', () => {
  const a = base();
  const b = base();
  a.engine.mod[0] = { source: 'lfo1', destination: 'pan', amount: 20 };
  b.engine.mod[0] = { source: 'lfo1', destination: 'pan', amount: 60 };
  a.engine.mod[1] = { source: 'lfo1', destination: 'amp', amount: 20 };
  b.engine.mod[1] = { source: 'lfo2', destination: 'amp', amount: 20 };
  assert.deepEqual(summarizeMorph(definition, a, b), { gliding: 1, switching: ['mod[1]'], patternSwitches: false });
});

test('a different Pattern switches as one unit', () => {
  const a = base();
  const b = base();
  b.pattern.mode = 'arp';
  assert.equal(summarizeMorph(definition, a, b).patternSwitches, true);
  const c = base();
  c.pattern.steps[0].velocity = 30;
  assert.equal(summarizeMorph(definition, a, c).patternSwitches, true);
});
