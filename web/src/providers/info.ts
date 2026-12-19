// What the UI says about each provider that is not a translatable sentence: its name and the pages the disclosure links
// to (docs/privacy.md, Disclosure). Provider names are brand names and are not translated.

import type { Provider } from './models.ts';

export const PROVIDER_NAMES: Readonly<Record<Provider, string>> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini' };

export interface ProviderLinks {
  readonly policy: string;
  readonly keyPage: string;
}

export const PROVIDER_LINKS: Readonly<Record<Provider, ProviderLinks>> = {
  anthropic: { policy: 'https://www.anthropic.com/legal/privacy', keyPage: 'https://console.anthropic.com/settings/limits' },
  openai: { policy: 'https://openai.com/policies/privacy-policy', keyPage: 'https://platform.openai.com/settings/organization/limits' },
  gemini: { policy: 'https://ai.google.dev/gemini-api/terms', keyPage: 'https://aistudio.google.com/apikey' },
};

/** OpenRouter is a preset of the OpenAI-compatible endpoints, not a first-party provider; Privacy links it too. */
export const OPENROUTER_LINKS: ProviderLinks = { policy: 'https://openrouter.ai/privacy', keyPage: 'https://openrouter.ai/settings/credits' };
