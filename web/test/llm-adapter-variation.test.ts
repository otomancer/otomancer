// The whole path of one Variation through each new adapter: the composed request in the adapter's shape, a mock
// provider stream, and the validated Patch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { definition, llmToPatch, patchToLlm } from '@llm-synth/schema';
import { createAdapter } from '../src/llm/adapters.ts';
import { DIRECTIONS, composeRequest } from '../src/llm/compose.ts';
import { refinementInput } from '../src/llm/refine.ts';
import { runVariation } from '../src/llm/variation.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { respond, sse } from './support/sseFetch.ts';

const arrays = JSON.parse(readFileSync(new URL('./fixtures/glass-rain.arrays.json', import.meta.url), 'utf8'));
const mapped = llmToPatch(definition, arrays, 'arrays');
assert.ok(mapped.ok);
const chunks = (json: string) => json.match(/[\s\S]{1,200}/g)!;

const streams = {
  anthropic: (json: string) =>
    sse(
      { type: 'message_start', message: { usage: { input_tokens: 10 } } },
      ...chunks(json).map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 20 } },
      { type: 'message_stop' },
    ),
  gemini: (json: string) =>
    sse(
      { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
      ...chunks(json).map((text) => ({ event_type: 'step.delta', index: 0, delta: { type: 'text', text } })),
      { event_type: 'interaction.completed', interaction: { status: 'completed', usage: { total_input_tokens: 10, total_output_tokens: 20 } } },
    ),
};

for (const provider of ['anthropic', 'gemini'] as const) {
  test(`${provider}: a streamed answer in the adapter's shape becomes the Patch`, async () => {
    const answer = JSON.stringify(patchToLlm(definition, mapped.patch, createAdapter(provider, {}, respond(200, '').fetchFn).shape, mapped.explanation));
    const adapter = createAdapter(provider, { apiKey: 'k' }, respond(200, streams[provider](answer), {}, 64).fetchFn);
    const request = composeRequest({ shape: adapter.shape, model: DEFAULT_MODEL[provider], prompt: 'glassy rain', direction: DIRECTIONS[0]! });
    const result = await runVariation({ adapter, request, signal: new AbortController().signal });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.patch.name, 'Glass Rain');
    assert.deepEqual(result.report, []);
    assert.deepEqual(result.usage, { inputTokens: 10, cachedInputTokens: 0, outputTokens: 20 });
  });
}

test('anthropic: a Refinement in the fixed shape returns the Patch with its declarations', async () => {
  const refinement = refinementInput({ entryId: 'e1', name: 'Glass Rain', patch: mapped.patch, provenance: { prompt: 'glassy rain' } });
  const answer = JSON.stringify({ changesMacros: false, changesPattern: false, ...patchToLlm(definition, { ...mapped.patch, name: 'Darker Rain' }, 'fixed', 'Darker.') });
  const { fetchFn, calls } = respond(200, streams.anthropic(answer), {}, 64);
  const adapter = createAdapter('anthropic', { apiKey: 'k' }, fetchFn);
  const request = composeRequest({ shape: adapter.shape, model: DEFAULT_MODEL.anthropic, prompt: 'darker', direction: DIRECTIONS[0]!, refinement });
  const result = await runVariation({ adapter, request, signal: new AbortController().signal, refinement: { base: refinement.patch } });
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.patch.name, 'Darker Rain');
  assert.deepEqual([result.changesMacros, result.changesPattern], [false, false]);
  assert.deepEqual(result.report, []);
  const sent = JSON.parse(calls[0]!.body).output_config.format.schema;
  assert.deepEqual(Object.keys(sent.properties).slice(0, 2), ['changesMacros', 'changesPattern']);
});
