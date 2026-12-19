import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter } from '../src/llm/adapters.ts';
import type { StreamFetch } from '../src/llm/adapter.ts';

const never: StreamFetch = async () => {
  throw new Error('no network in this test');
};

test('every first-party provider has an adapter that declares its capabilities', () => {
  const of = (provider: 'anthropic' | 'openai' | 'gemini') => {
    const adapter = createAdapter(provider, { apiKey: 'k' }, never);
    return { shape: adapter.shape, ...adapter.capabilities };
  };
  assert.deepEqual(of('openai'), { shape: 'arrays', rangesEnforced: true, caching: 'automatic', effort: 'reasoning.effort' });
  assert.deepEqual(of('anthropic'), { shape: 'fixed', rangesEnforced: false, caching: 'markers', effort: 'output_config.effort' });
  assert.deepEqual(of('gemini'), { shape: 'arrays', rangesEnforced: true, caching: 'automatic', effort: 'generation_config.thinking_level' });
});
