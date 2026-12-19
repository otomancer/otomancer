// Seams: the nearest-neighbour baseline with the embedding injected, and the keyword rule table. Both pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch } from '@llm-synth/schema';
import { validatePatch } from '../../web/src/validation/validate.ts';
import { withParam } from '../../web/src/state/params.ts';
import { keywordRefine, nearestNeighbour } from '../src/baseline.ts';

const entry = (slug: string, prompt?: string) => ({ id: `factory:${slug}`, patch: initPatch(definition), ...(prompt !== undefined ? { prompt } : {}) });
/** Vectors by text; a text the test did not expect is a failure. */
const embedder = (vectors: Record<string, number[]>) => async (texts: readonly string[]) => texts.map((t) => vectors[t] ?? assert.fail(`embedded "${t}"`));

test('nearest-neighbour picks the factory Patch whose curated Prompt points the same way, whatever the vector length', async () => {
  const found = await nearestNeighbour(
    [{ id: 'a', text: 'fog' }, { id: 'b', text: 'zap' }],
    [entry('init'), entry('mist', 'sea mist'), entry('laser', 'laser gun')],
    embedder({ fog: [1, 0], zap: [0, 1], 'sea mist': [9, 1], 'laser gun': [0.1, 0.2] }),
  );
  assert.deepEqual([...found].map(([id, n]) => [id, n.entry.id]), [['a', 'factory:mist'], ['b', 'factory:laser']]);
});

test('with no curated Prompt there is no neighbour, and the embedding is not called', async () => {
  const found = await nearestNeighbour([{ id: 'a', text: 'fog' }], [entry('init')], async () => assert.fail('called'));
  assert.equal(found.size, 0);
});

const base = () => withParam(initPatch(definition), 'filter.cutoff', 2000);

test('keyword rules: darker closes the filter and tilts down, and leaves the starting Patch alone', () => {
  const start = base();
  const { patch, rules } = keywordRefine(start, 'Make it DARKER');
  assert.deepEqual(rules, ['darker']);
  assert.equal(patch.engine.filter.cutoff, 1000);
  assert.equal(patch.engine.fx.tone.tilt, -2);
  assert.equal(start.engine.filter.cutoff, 2000);
});

test('keyword rules: several in one instruction, each on the result of the one before', () => {
  const { patch, rules } = keywordRefine(base(), 'brighter and with a bit more bite');
  assert.deepEqual(rules, ['brighter', 'bite']);
  assert.equal(patch.engine.filter.cutoff, 4000);
  assert.equal(patch.engine.filter.resonance, 25);
  assert.equal(patch.engine.fx.drive.amount, 20);
});

test('keyword rules: movement, speed and space', () => {
  const moved = keywordRefine(base(), 'give it much more movement, it feels too static');
  assert.deepEqual(moved.rules, ['movement']);
  assert.deepEqual(moved.patch.engine.mod[0], { source: 'lfo1', destination: 'filter-cutoff', amount: 12 });
  assert.equal(moved.patch.engine.fx.chorus.mix, 30);

  const arp = { ...base(), tempo: 112, pattern: { ...base().pattern, mode: 'arp', division: '1/8' } };
  const faster = keywordRefine(arp, 'make the pattern faster and busier');
  assert.deepEqual(faster.rules, ['faster', 'busier']);
  assert.equal(faster.patch.tempo, 140);
  assert.equal(faster.patch.pattern.division, '1/16');

  const hall = keywordRefine(base(), 'put it in a huge cathedral');
  assert.deepEqual(hall.rules, ['space']);
  assert.deepEqual([hall.patch.engine.fx.reverb.mix, hall.patch.engine.fx.reverb.size, hall.patch.engine.fx.reverb.decay], [45, 90, 7.5]);
});

test('keyword rules: an instruction no rule knows gives the starting Patch back', () => {
  const { patch, rules } = keywordRefine(base(), 'more squirrels');
  assert.deepEqual(rules, []);
  assert.deepEqual(patch, base());
});

test('keyword rules stay inside the schema ranges, as validation sees it', () => {
  const extreme = { ...withParam(withParam(base(), 'filter.cutoff', 18000), 'filter.resonance', 95), tempo: 230 };
  const { patch } = keywordRefine(extreme, 'brighter, more bite and faster');
  const result = validatePatch(definition, patch, 'import');
  assert.ok(result.ok);
  assert.deepEqual(result.report, []);
  assert.equal(patch.engine.filter.cutoff, 20000);
});
