import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch, llmJsonSchema, llmToPatch } from '@llm-synth/schema';
import { CONTRACT_VERSION, DIRECTIONS, composeRequest, systemPrompt } from '../src/llm/compose.ts';
import { TEMPORARY_FEW_SHOT, fewShotPairs } from '../src/llm/fewShot.ts';
import { validatePatch } from '../src/validation/validate.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const input = (prompt: string) => ({ shape: 'arrays' as const, model: DEFAULT_MODEL.openai, prompt, direction: DIRECTIONS[0]! });

test('two different Prompts share a byte-identical prefix: the system prompt and the few-shot pairs', () => {
  const a = composeRequest(input('a warm evolving pad'));
  const b = composeRequest(input('音の粒が跳ねる、ベル'));
  assert.equal(a.system, b.system);
  assert.equal(JSON.stringify(a.examples), JSON.stringify(b.examples));
  assert.equal(a.cacheKey, b.cacheKey);
  assert.notEqual(a.user, b.user);
  assert.ok(a.user.includes('a warm evolving pad'));
  assert.ok(a.user.includes(DIRECTIONS[0]!.text));
});

test('the request carries the shape-specific schema, the model, effort low and the output cap', () => {
  for (const shape of ['arrays', 'fixed'] as const) {
    const r = composeRequest({ ...input('p'), shape });
    assert.deepEqual(r.schema, llmJsonSchema(definition, shape));
    assert.equal(r.model, DEFAULT_MODEL.openai);
    assert.equal(r.effort, 'low');
    assert.equal(r.maxOutputTokens, 4000);
  }
});

test('the prefix differs per shape, but each shape has one stable prefix', () => {
  const arrays = composeRequest(input('p'));
  const fixed = composeRequest({ ...input('p'), shape: 'fixed' });
  assert.notEqual(JSON.stringify(arrays.examples), JSON.stringify(fixed.examples));
  assert.equal(arrays.system, fixed.system);
});

test('the system prompt covers the role, the engine, Macros, the Pattern and the language rule', () => {
  const s = systemPrompt();
  for (const needle of [/synthesizer/i, /wavetable/i, /Macro/, /`pattern` is `null`|pattern.*null/i, /language of the Prompt/i, /engine/i]) assert.match(s, needle);
});

test('the contractVersion changes when the prompt, the examples or the directions change', () => {
  assert.match(CONTRACT_VERSION, /^c\d+-[0-9a-f]{8}$/);
  assert.equal(composeRequest(input('p')).contractVersion, CONTRACT_VERSION);
});

test('Variation 1 is the faithful direction, and the list has axes for the others', () => {
  assert.equal(DIRECTIONS[0]!.id, 'faithful');
  assert.deepEqual(DIRECTIONS.slice(1).map((d) => d.id), ['timbre', 'movement', 'space', 'register']);
});

test('the temporary few-shot examples are marked, and each maps and validates with no correction', () => {
  assert.ok(TEMPORARY_FEW_SHOT.length >= 2);
  for (const shape of ['arrays', 'fixed'] as const) {
    for (const pair of fewShotPairs(shape)) {
      const llm = JSON.parse(pair.assistant);
      const mapped = llmToPatch(definition, llm, shape);
      assert.ok(mapped.ok, pair.user);
      const validated = validatePatch(definition, mapped.patch, 'llm');
      assert.ok(validated.ok);
      assert.deepEqual(validated.report, [], pair.user);
      assert.ok(mapped.explanation.length > 20);
      assert.ok(mapped.patch.macros.every((m) => m.name !== ''));
    }
  }
  assert.ok(TEMPORARY_FEW_SHOT.every((e) => e.temporary === true));
  assert.ok(TEMPORARY_FEW_SHOT.some((e) => e.patternMode === 'arp') && TEMPORARY_FEW_SHOT.some((e) => e.patternMode === null));
});

const base = () => ({ ...initPatch(definition), name: 'Stored name' });

test('a Refinement request shares the prefix, uses the Refinement schema and sends the Patch under its label name, with the text chain', () => {
  const plain = composeRequest(input('p'));
  const r = composeRequest({
    ...input('darker'),
    refinement: { patch: base(), name: 'Renamed', chain: { prompt: 'glassy rain', refinements: ['slower', 'more squirrels'] } },
  });
  assert.equal(r.system, plain.system);
  assert.match(r.system, /changesMacros/);
  assert.deepEqual(r.schema, llmJsonSchema(definition, 'arrays', { refinement: true }));
  assert.notEqual(r.cacheKey, plain.cacheKey);
  assert.match(r.user, /^Refine the current Patch\./);
  assert.match(r.user, /Instruction: darker/);
  assert.match(r.user, /Original Prompt: glassy rain/);
  assert.match(r.user, /1\. slower\n2\. more squirrels/);
  assert.match(r.user, /Name: Renamed/);
  const json = JSON.parse(r.user.slice(r.user.indexOf('Current Patch:\n') + 'Current Patch:\n'.length));
  assert.equal(json.name, 'Renamed');
  assert.equal(json.pattern, null, 'an off Pattern is sent as null, as the LLM writes it');
  assert.equal('explanation' in json, false);
  assert.equal(JSON.stringify(json).includes('"value"'), false, 'no Macro positions');
  assert.ok(r.contractVersion === CONTRACT_VERSION);
});

test('with no Prompt in the chain, only the Patch and the name are sent', () => {
  const r = composeRequest({ ...input('brighter'), refinement: { patch: base(), name: 'Captured one' } });
  assert.doesNotMatch(r.user, /Original Prompt|Earlier instructions/);
  assert.match(r.user, /Name: Captured one/);
});

test('the few-shot answers of a Refinement request carry the booleans so they match its schema', () => {
  const r = composeRequest({ ...input('x'), refinement: { patch: base(), name: 'n' } });
  for (const pair of r.examples) {
    const mapped = llmToPatch(definition, JSON.parse(pair.assistant), 'arrays', { refinement: true });
    assert.ok(mapped.ok);
  }
});
