// Text-only requests must not change when the Reference image is added ([Reference image, Generation](../../docs/reference-image.md#generation)).
// The literals were taken from the code before the image was added: they are not recomputed from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { CONTRACT_VERSION, DIRECTIONS, composeRequest } from '../src/llm/compose.ts';
import { createOpenAiAdapter } from '../src/llm/openai.ts';
import { collect, respond, sse } from './support/sseFetch.ts';

test('a text-only request keeps its contractVersion, cache key and the exact OpenAI body', async () => {
  const request = composeRequest({ shape: 'arrays', model: 'm', prompt: 'a warm pad', direction: DIRECTIONS[0]! });
  assert.equal(CONTRACT_VERSION, 'c1-e7a4fab0');
  assert.equal(request.cacheKey, 'otomancer-c1-e7a4fab0-arrays');
  const { fetchFn, calls } = respond(200, sse({ type: 'response.completed', response: {} }));
  await collect(createOpenAiAdapter({ baseUrl: 'https://x/v1' }, fetchFn), request);
  assert.equal(calls[0]!.body.length, 31756);
  assert.equal(createHash('sha256').update(calls[0]!.body).digest('hex'), '17e846e80ea10ceb3bf5131a313ad1c6fda20c73a7d9f2559baa272627e3d964');
});
