// Which adapter serves which provider. Anthropic and Gemini arrive with ticket 23, OpenAI-compatible endpoints with 24.
import type { Provider } from '../providers/models.ts';
import type { Adapter, AdapterConfig, StreamFetch } from './adapter.ts';
import { OPENAI_BASE_URL, createOpenAiAdapter } from './openai.ts';

export const BASE_URL: Readonly<Partial<Record<Provider, string>>> = { openai: OPENAI_BASE_URL };

/** The adapter for a first-party provider, or `null` while its adapter does not exist yet. */
export function createAdapter(provider: Provider, config: Pick<AdapterConfig, 'apiKey'>, fetchFn: StreamFetch): Adapter | null {
  const baseUrl = BASE_URL[provider];
  if (provider === 'openai' && baseUrl !== undefined) return createOpenAiAdapter({ baseUrl, ...config }, fetchFn);
  return null;
}

export const hasAdapter = (provider: Provider): boolean => BASE_URL[provider] !== undefined;
