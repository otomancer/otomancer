import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter, hasAdapter } from '../src/llm/adapters.ts';
import { PROVIDERS } from '../src/providers/models.ts';
import type { StreamFetch } from '../src/llm/adapter.ts';

const never: StreamFetch = async () => {
  throw new Error('no network in this test');
};

test('OpenAI has an adapter (arrays shape); Anthropic and Gemini have none until ticket 23', () => {
  assert.equal(createAdapter('openai', { apiKey: 'k' }, never)?.shape, 'arrays');
  assert.equal(createAdapter('anthropic', { apiKey: 'k' }, never), null);
  assert.equal(createAdapter('gemini', { apiKey: 'k' }, never), null);
  assert.deepEqual(PROVIDERS.filter(hasAdapter), ['openai']);
});
