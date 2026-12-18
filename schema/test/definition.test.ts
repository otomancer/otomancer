import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, findParam } from '../src/index.ts';

const countByGroup = (): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const p of definition.params) {
    const section = p.id.startsWith('mod[') ? 'mod' : p.id.split('.')[0]!;
    counts[section] = (counts[section] ?? 0) + 1;
  }
  return counts;
};

test('Patch schema v1 has 83 Engine parameters with unique ids and dense numeric ids', () => {
  assert.equal(definition.schemaVersion, 1);
  assert.equal(definition.params.length, 83);
  assert.equal(new Set(definition.params.map((p) => p.id)).size, 83);
  definition.params.forEach((p, i) => assert.equal(p.num, i));
});

test('parameters per section match Patch schema v1', () => {
  assert.deepEqual(countByGroup(), {
    voice: 6, oscA: 7, oscB: 6, noise: 2, filter: 7, ampEnv: 5, modEnv: 4,
    lfo1: 6, lfo2: 4, mod: 18, fx: 18,
  });
});

test('known parameters carry the documented range, unit, curve and default', () => {
  const cutoff = findParam('filter.cutoff');
  assert.deepEqual(
    [cutoff.type, cutoff.type === 'float' && [cutoff.min, cutoff.max, cutoff.unit, cutoff.curve, cutoff.default]],
    ['float', [20, 20000, 'Hz', 'log', 12000]],
  );
  const glide = findParam('voice.glide');
  assert.ok(glide.type === 'float' && glide.curve === 'log0' && glide.min === 0 && glide.max === 2000);
  const bend = findParam('voice.bendRange');
  assert.ok(bend.type === 'int' && bend.curve === 'int' && bend.default === 2 && bend.max === 24);
  const level = findParam('voice.level');
  assert.ok(level.type === 'float' && level.min === -24 && level.max === 6 && level.unit === 'dB');
  assert.equal(findParam('fx.delay.pingPong').default, true);
  assert.equal(findParam('lfo2.division').default, '4/1');
});

test('shared enumerations have the documented sizes', () => {
  assert.equal(definition.enums.wavetables.length, 32);
  assert.equal(definition.enums.divisions.length, 15);
  assert.equal(definition.enums.modSources.length, 10);
  assert.equal(definition.enums.modDestinations.length, 15);
  assert.deepEqual(definition.enums.divisions.slice(0, 3), ['1/32', '1/16T', '1/16']);
  const delayDivision = findParam('fx.delay.division');
  assert.ok(delayDivision.type === 'enum' && delayDivision.values.at(-1) === '1/2');
  assert.equal(delayDivision.values.length, 11);
});

test('every default lies in range and every curve is usable', () => {
  for (const p of definition.params) {
    if (p.type === 'float' || p.type === 'int') {
      assert.ok(p.default >= p.min && p.default <= p.max, p.id);
      if (p.curve === 'log') assert.ok(p.min > 0, `${p.id}: log needs a minimum above 0`);
      if (p.curve === 'log0') assert.equal(p.min, 0, p.id);
      assert.equal(p.type === 'int', p.curve === 'int', `${p.id}: int type iff int curve`);
    } else if (p.type === 'enum') {
      assert.ok(p.values.includes(p.default), p.id);
    }
  }
});

test('Macro, Tempo and Pattern tables have the documented shapes', () => {
  assert.equal(definition.macros.count, 4);
  assert.equal(definition.macros.maxTargets, 8);
  assert.deepEqual([definition.macros.nameLength.min, definition.macros.nameLength.max], [1, 24]);
  assert.deepEqual([definition.macros.amount.min, definition.macros.amount.max], [-100, 100]);
  assert.deepEqual(
    [definition.tempo.min, definition.tempo.max, definition.tempo.default, definition.tempo.curve],
    [40, 240, 120, 'lin'],
  );
  assert.equal(definition.pattern.chord.maxLength, 6);
  assert.equal(definition.pattern.steps.maxLength, 16);
  assert.deepEqual(definition.pattern.stepFields.map((f) => f.id), ['steps[k].offset', 'steps[k].velocity', 'steps[k].gate', 'steps[k].probability']);
  assert.deepEqual(definition.pattern.fields.map((f) => f.id), [
    'pattern.mode', 'pattern.root', 'pattern.chord', 'pattern.order', 'pattern.octaves',
    'pattern.division', 'pattern.swing', 'pattern.steps',
  ]);
});

test('Macro targets may be any float parameter, including mod amounts', () => {
  const targets = definition.params.filter((p) => p.type === 'float').map((p) => p.id);
  assert.ok(targets.includes('mod[3].amount'));
  assert.ok(!targets.includes('voice.bendRange'));
  assert.equal(targets.length, 52);
});
