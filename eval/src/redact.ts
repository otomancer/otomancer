// API keys come from the environment and must reach nothing that is written or printed. A provider's error, a model's
// answer or a mistyped command line can carry one back.

/** The environment variable each provider's key is read from. */
export const KEY_VARIABLES = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  gemini: 'GEMINI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  ollama: 'LLM_SYNTH_ENDPOINT_API_KEY',
  llamacpp: 'LLM_SYNTH_ENDPOINT_API_KEY',
  lmstudio: 'LLM_SYNTH_ENDPOINT_API_KEY',
  custom: 'LLM_SYNTH_ENDPOINT_API_KEY',
} as const;

/**
 * Removes every key set in the environment from a text, however short it is. Because a short one also occurs in
 * ordinary words, apply it to text that came from outside (answers, errors, arguments), not to whole documents.
 */
export function redactor(env: Readonly<Record<string, string | undefined>>): (text: string) => string {
  const keys = [...new Set(Object.values(KEY_VARIABLES).flatMap((v) => env[v]?.trim() || []))]
    // Longest first: one key may contain another.
    .sort((a, b) => b.length - a.length)
    .flatMap((key) => [key, JSON.stringify(key).slice(1, -1)]);
  return (text) => keys.reduce((t, k) => t.replaceAll(k, '[redacted]'), text);
}
