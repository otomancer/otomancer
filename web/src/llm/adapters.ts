// Which adapter serves which first-party provider. Saved OpenAI-compatible endpoints use `compatible.ts`.
import type { Provider } from '../providers/models.ts';
import type { Adapter, AdapterConfig, StreamFetch } from './adapter.ts';
import { ANTHROPIC_BASE_URL, createAnthropicAdapter } from './anthropic.ts';
import { GEMINI_BASE_URL, createGeminiAdapter } from './gemini.ts';
import { OPENAI_BASE_URL, createOpenAiAdapter } from './openai.ts';

const ADAPTERS: Readonly<Record<Provider, { baseUrl: string; create: (config: AdapterConfig, fetchFn: StreamFetch) => Adapter }>> = {
  anthropic: { baseUrl: ANTHROPIC_BASE_URL, create: createAnthropicAdapter },
  openai: { baseUrl: OPENAI_BASE_URL, create: createOpenAiAdapter },
  gemini: { baseUrl: GEMINI_BASE_URL, create: createGeminiAdapter },
};

export function createAdapter(provider: Provider, config: Pick<AdapterConfig, 'apiKey'>, fetchFn: StreamFetch): Adapter {
  const { baseUrl, create } = ADAPTERS[provider];
  return create({ baseUrl, ...config }, fetchFn);
}
