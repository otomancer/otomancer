// The frozen Prompt set (docs/testing.md, Generation evaluation, Prompt set).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { definition } from '@llm-synth/schema';
import { validatePatch } from '../../web/src/validation/validate.ts';
import { fewShotPairs } from '../../web/src/llm/fewShot.ts';
import { loadPromptSet } from '../src/promptSet.ts';

const set = loadPromptSet();
const of = (category: string) => set.prompts.filter((p) => p.category === category);
const count = (values: readonly (string | undefined)[]) => values.reduce<Record<string, number>>((m, v) => ((m[v!] = (m[v!] ?? 0) + 1), m), {});

test('48 Prompts with unique ids and texts, versioned by promptSetVersion', () => {
  assert.equal(set.promptSetVersion, 1);
  assert.equal(set.prompts.length, 48);
  assert.equal(new Set(set.prompts.map((p) => p.id)).size, 48);
  assert.equal(new Set(set.prompts.map((p) => p.text)).size, 48);
  for (const p of set.prompts) assert.match(p.id, /^[a-z0-9-]+$/, 'an id is a file name');
});

test('24 in English: 4 families x 3 styles x 2', () => {
  const english = of('english');
  assert.equal(english.length, 24);
  assert.ok(english.every((p) => p.language === 'en'));
  const cells = count(english.map((p) => `${p.family}/${p.style}`));
  const expected: Record<string, number> = {};
  for (const family of ['pad-texture', 'bass-lead', 'plucked-percussive', 'fx']) for (const style of ['concrete', 'imagery', 'rhythmic']) expected[`${family}/${style}`] = 2;
  assert.deepEqual(cells, expected);
});

test('14 for the language rule: 2 in each of the seven UI languages', () => {
  assert.deepEqual(count(of('language').map((p) => p.language)), { en: 2, it: 2, fr: 2, es: 2, de: 2, ja: 2, 'zh-Hans': 2 });
});

test('6 Refinements, each on a fixed starting Patch that is valid as it is', () => {
  const refinements = of('refinement');
  assert.equal(refinements.length, 6);
  for (const p of refinements) {
    assert.ok(p.source, p.id);
    const result = validatePatch(definition, p.source!.patch, 'import');
    assert.ok(result.ok, p.id);
    assert.deepEqual(result.report, [], p.id);
  }
  assert.ok(refinements.some((p) => p.source!.provenance.prompt === undefined), 'the Patch-with-no-Prompt path is covered');
  assert.ok(refinements.some((p) => p.source!.provenance.prompt !== undefined), 'the text-chain path is covered');
});

test('4 stress Prompts, one per kind', () => {
  assert.deepEqual(of('stress').map((p) => p.stress).sort(), ['maximal-arrays', 'out-of-domain', 'out-of-range', 'vague']);
});

test('no Prompt equals a few-shot Prompt', () => {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  // The four curated Prompts, verbatim from docs/factory-patches.md (Few-shot set), and the ones the build renders.
  const fewShot = [
    'glacier at dawn — slow, shimmering, endless',
    'fat rubbery bass that bounces, funky and round',
    'wooden kalimba notes rippling up and down like water drops',
    'a broken radio hunting for a station in the middle of a storm',
    ...fewShotPairs('arrays').map((pair) => pair.user),
  ].map(norm);
  for (const p of set.prompts) assert.ok(!fewShot.includes(norm(p.text)), p.text);
});

test('the set is frozen: a change to the Prompts or starting Patches needs a new promptSetVersion', () => {
  const hash = createHash('sha256');
  hash.update(readFileSync(new URL('../prompts.json', import.meta.url)));
  for (const f of readdirSync(new URL('../patches/', import.meta.url)).sort()) hash.update(readFileSync(new URL(`../patches/${f}`, import.meta.url)));
  const frozen: Record<number, string> = { 1: '48f08fda93108911' };
  assert.equal(hash.digest('hex').slice(0, 16), frozen[set.promptSetVersion]);
});
