// The few-shot set ([Factory Patches v1, Few-shot set](../../docs/factory-patches.md#few-shot-set)): four factory Patches,
// listed in content/few-shot.json, rendered into the cached prefix in both LLM-facing shapes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { definition, llmToPatch } from '@llm-synth/schema';
import { loadFactory } from '../src/factory/factory.ts';
import * as fewShot from '../src/llm/fewShot.ts';
import { DIRECTIONS, composeRequest } from '../src/llm/compose.ts';
import { validatePatch } from '../src/validation/validate.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const PROMPTS = [
  'glacier at dawn — slow, shimmering, endless',
  'fat rubbery bass that bounces, funky and round',
  'wooden kalimba notes rippling up and down like water drops',
  'a broken radio hunting for a station in the middle of a storm',
];
const list = JSON.parse(readFileSync(new URL('../../content/few-shot.json', import.meta.url), 'utf8')) as string[];
const entries = () => list.map((slug) => loadFactory().find((e) => e.id === `factory:${slug}`)!);

test('content/few-shot.json lists the four slugs in order, and each is a factory Patch carrying the verbatim Prompt', () => {
  assert.equal(list.length, 4);
  assert.deepEqual(entries().map((e) => e.prompt), PROMPTS);
});

test('the set shows exactly one non-null Pattern (an arp, slot 16), all 4 Macros filled with 2-6 float targets, a 2-4 sentence Explanation', () => {
  const floats = new Set(definition.params.filter((p) => p.type === 'float').map((p) => p.id));
  const patterns = entries().map((e) => e.patch.pattern.mode);
  assert.deepEqual(patterns, ['off', 'off', 'arp', 'off']);
  for (const e of entries()) {
    assert.equal(e.patch.macros.length, 4);
    for (const m of e.patch.macros) {
      assert.notEqual(m.name, '', e.id);
      assert.ok(m.targets.length >= 2 && m.targets.length <= 6, `${e.id} ${m.name}`);
      assert.ok(m.targets.every((t: { param: string }) => floats.has(t.param)));
    }
    const sentences = e.explanation!.split(/(?<=[.!?])\s+/).filter(Boolean);
    assert.ok(sentences.length >= 2 && sentences.length <= 4, `${e.id}: ${sentences.length} sentences`);
  }
});

test('the Explanation names the Macros of its Patch', () => {
  for (const e of entries()) for (const m of e.patch.macros) assert.ok(e.explanation!.includes(m.name), `${e.id} does not name ${m.name}`);
});

test('the pairs of both shapes use the verbatim Prompts, and each answer maps and validates with no correction', () => {
  for (const shape of ['arrays', 'fixed'] as const) {
    const pairs = fewShot.fewShotPairs(shape, (p) => p);
    assert.deepEqual(pairs.map((p) => p.user), PROMPTS);
    pairs.forEach((pair, i) => {
      const mapped = llmToPatch(definition, JSON.parse(pair.assistant), shape);
      assert.ok(mapped.ok, pair.user);
      assert.equal(mapped.explanation, entries()[i]!.explanation);
      const validated = validatePatch(definition, mapped.patch, 'llm');
      assert.ok(validated.ok);
      assert.deepEqual(validated.report, [], pair.user);
    });
  }
});

test('the temporary examples are gone', () => {
  assert.equal('TEMPORARY_FEW_SHOT' in fewShot, false);
});

test('the cached prefix stays within the 6-8k token budget, by a conservative estimate', () => {
  // No tokenizer is available offline. JSON of numbers and short keys runs at about 3 characters per token, so the
  // characters are divided by 3 (a pessimistic count; prose runs at about 4).
  const input = { model: DEFAULT_MODEL.openai, prompt: 'p', direction: DIRECTIONS[0]! };
  for (const shape of ['arrays', 'fixed'] as const) {
    for (const refinement of [false, true]) {
      const r = composeRequest({ ...input, shape, ...(refinement ? { refinement: { patch: validatePatchOf(), name: 'n' } } : {}) });
      const chars = r.system.length + r.examples.reduce((n, e) => n + e.user.length + e.assistant.length, 0);
      const estimate = Math.round(chars / 3);
      console.log(`prefix ${shape}${refinement ? ' (refinement)' : ''}: ${chars} chars, ~${estimate} tokens`);
      assert.ok(estimate <= 8000, `${shape}: ~${estimate} tokens`);
    }
  }
});

function validatePatchOf() {
  return entries()[0]!.patch;
}
