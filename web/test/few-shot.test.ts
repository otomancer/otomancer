// The few-shot set ([Factory Patches v1, Few-shot set](../../docs/factory-patches.md#few-shot-set)): four factory Patches,
// listed in content/few-shot.json, rendered into the cached prefix in both LLM-facing shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { definition, initPatch, llmToPatch } from '@llm-synth/schema';
import { loadFactory } from '../src/factory/factory.ts';
import type { FactoryEntry } from '../src/factory/factory.ts';
import { fewShotPairs } from '../src/llm/fewShot.ts';
import { DIRECTIONS, composeRequest } from '../src/llm/compose.ts';
import { validatePatch } from '../src/validation/validate.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const PROMPTS = [
  'glacier at dawn — slow, shimmering, endless',
  'fat rubbery bass that bounces, funky and round',
  'wooden kalimba notes rippling up and down like water drops',
  'a broken radio hunting for a station in the middle of a storm',
];
const slugs = JSON.parse(readFileSync(new URL('../../content/few-shot.json', import.meta.url), 'utf8')) as string[];
const factory = loadFactory();
const entries: FactoryEntry[] = slugs.map((slug) => {
  const entry = factory.find((e) => e.id === `factory:${slug}`);
  assert.ok(entry, `${slug} is not a factory Patch`);
  return entry;
});
const words = (text: string) => text.trim().split(/\s+/).length;

test('content/few-shot.json lists the four slugs in order, and each is a factory Patch carrying the verbatim Prompt', () => {
  assert.equal(slugs.length, 4);
  assert.deepEqual(entries.map((e) => e.prompt), PROMPTS);
});

test('the writing rules: a Prompt of 5-15 words, a Patch name of 1-3 words unique in the factory set', () => {
  for (const e of entries) {
    const n = words(e.prompt ?? '');
    assert.ok(n >= 5 && n <= 15, `${e.id}: ${n} words in the Prompt`);
  }
  for (const e of factory.filter((f) => f.id !== 'factory:init')) assert.ok(words(e.patch.name) <= 3, e.patch.name);
  const names = factory.map((e) => e.patch.name);
  assert.equal(new Set(names).size, names.length);
});

test('the set shows exactly one non-null Pattern (an arp, slot 16), all 4 Macros filled with 2-6 float targets, a 2-4 sentence Explanation', () => {
  const floats = new Set(definition.params.filter((p) => p.type === 'float').map((p) => p.id));
  assert.deepEqual(entries.map((e) => e.patch.pattern.mode), ['off', 'off', 'arp', 'off']);
  for (const e of entries) {
    assert.equal(e.patch.macros.length, 4);
    for (const m of e.patch.macros) {
      assert.notEqual(m.name, '', e.id);
      assert.ok(m.targets.length >= 2 && m.targets.length <= 6, `${e.id} ${m.name}`);
      assert.ok(m.targets.every((t: { param: string }) => floats.has(t.param)));
    }
    const sentences = (e.explanation ?? '').split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 4, `${e.id}: ${sentences.length} sentences`);
  }
});

test('the Explanation names the Macros of its Patch', () => {
  for (const e of entries) for (const m of e.patch.macros) assert.ok((e.explanation ?? '').includes(m.name), `${e.id} does not name ${m.name}`);
});

test('the pairs of both shapes use the verbatim Prompts, and each answer maps and validates with no correction', () => {
  for (const shape of ['arrays', 'fixed'] as const) {
    const pairs = fewShotPairs(shape);
    assert.deepEqual(pairs.map((p) => p.user), PROMPTS);
    pairs.forEach((pair, i) => {
      const mapped = llmToPatch(definition, JSON.parse(pair.assistant), shape);
      assert.ok(mapped.ok, pair.user);
      assert.equal(mapped.explanation, entries[i]?.explanation);
      const validated = validatePatch(definition, mapped.patch, 'llm');
      assert.ok(validated.ok);
      assert.deepEqual(validated.report, [], pair.user);
    });
  }
});

test('the cached prefix stays within the 6-8k token budget, by a conservative estimate', () => {
  // No tokenizer is available offline. JSON of numbers and short keys runs at about 3 characters per token, so the
  // characters are divided by 3 (pessimistic; prose runs at about 4). The real count comes from a provider's usage.
  const input = { model: DEFAULT_MODEL.openai, prompt: 'p', direction: DIRECTIONS[0] ?? assert.fail('no direction') };
  for (const shape of ['arrays', 'fixed'] as const) {
    for (const refinement of [undefined, { patch: initPatch(definition), name: 'n' }]) {
      const r = composeRequest({ ...input, shape, ...(refinement ? { refinement } : {}) });
      const chars = r.system.length + r.examples.reduce((n, e) => n + e.user.length + e.assistant.length, 0);
      assert.ok(Math.round(chars / 3) <= 8000, `${shape}${refinement ? ' (refinement)' : ''}: ${chars} characters`);
    }
  }
});
