import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAdapter } from '../src/llm/adapters.ts';
import type { StreamFetch } from '../src/llm/adapter.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const never: StreamFetch = async () => {
  throw new Error('no network in this test');
};

test('every first-party provider has an adapter that declares its capabilities', () => {
  const of = (provider: 'anthropic' | 'openai' | 'gemini') => {
    const adapter = createAdapter(provider, { apiKey: 'k' }, never);
    const { constrainedOutput: _perModel, ...declared } = adapter.capabilities;
    return { shape: adapter.shape, ...declared };
  };
  for (const provider of ['openai', 'anthropic', 'gemini'] as const) {
    const adapter = createAdapter(provider, { apiKey: 'k' }, never);
    assert.equal(adapter.capabilities.constrainedOutput(DEFAULT_MODEL[provider]), true, provider);
  }
  assert.deepEqual(of('openai'), { shape: 'arrays', rangesEnforced: true, images: true, caching: 'automatic', effortField: 'reasoning.effort' });
  assert.deepEqual(of('anthropic'), { shape: 'fixed', rangesEnforced: false, images: false, caching: 'markers', effortField: 'output_config.effort' });
  assert.deepEqual(of('gemini'), { shape: 'arrays', rangesEnforced: true, images: false, caching: 'automatic', effortField: 'generation_config.thinking_level' });
});
