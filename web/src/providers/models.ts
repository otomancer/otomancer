// First-party providers and their models (docs/privacy.md, Providers and endpoints; docs/generation-contract.md,
// Defaults). The model field accepts any id; the curated list is what passed the model bar (docs/testing.md), and
// anything else is labelled "untested". Only OpenAI's default passed (evaluation run 2026-12-20_gpt-6.2-sol, docs/testing.md,
// Release evaluation); Anthropic and Gemini have no credentials in the project and ship untested until a community run (ticket 23).

export const PROVIDERS = ['anthropic', 'openai', 'gemini'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const isProvider = (value: unknown): value is Provider => PROVIDERS.includes(value as Provider);

export const DEFAULT_PROVIDER: Provider = 'openai';

export const DEFAULT_MODEL: Readonly<Record<Provider, string>> = {
  anthropic: 'claude-sonnet-5-5',
  openai: 'gpt-6.2-sol',
  // Gemini Flash, the mid-tier default (docs/generation-contract.md, Defaults).
  gemini: 'gemini-flash-latest',
};

export const CURATED_MODELS: Readonly<Record<Provider, readonly string[]>> = {
  anthropic: [],
  openai: [DEFAULT_MODEL.openai],
  gemini: [],
};

export const isCurated = (provider: Provider, model: string): boolean => CURATED_MODELS[provider].includes(model);
