// The text embedding of the nearest-neighbour baseline. It lives in the harness and never ships in the app
// (docs/testing.md, Baselines). It is multilingual by choice of model: the Prompt set has seven languages and the
// factory Prompts are English.
import type { StreamFetch } from '../../web/src/llm/adapter.ts';
import { KEY_VARIABLES, redactor } from './redact.ts';

/** Texts in, one vector each, in order. The seam the tests replace. */
export type Embedder = (texts: readonly string[]) => Promise<number[][]>;

export const EMBED_URL = 'https://api.openai.com/v1';
export const EMBED_MODEL = 'text-embedding-3-small';

/**
 * The key for an embedding server. It goes by the server, not by how the URL is spelled: the OpenAI key goes to
 * OpenAI only, and no other key ever does.
 */
export function embeddingKey(url: string, env: Readonly<Record<string, string | undefined>>): { variable: string; key: string | undefined; required: boolean } {
  const host = (u: string) => new URL(u).hostname.replace(/\.$/, '');
  const openai = host(url) === host(EMBED_URL);
  const variable = openai ? KEY_VARIABLES.openai : KEY_VARIABLES.custom;
  return { variable, key: env[variable]?.trim() || undefined, required: openai };
}

/** Any server with OpenAI's `/embeddings`: OpenAI itself, or a local one (Ollama, llama.cpp, LM Studio). */
export function httpEmbedder(
  config: { baseUrl: string; model: string; apiKey?: string },
  fetchFn: StreamFetch,
  redact: (text: string) => string = redactor({ [KEY_VARIABLES.custom]: config.apiKey }),
): Embedder {
  return async (texts) => {
    const response = await fetchFn(`${config.baseUrl.replace(/\/+$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(config.apiKey !== undefined ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await response.text();
    if (response.status !== 200) throw new Error(`the embedding call failed with status ${response.status}: ${redact(body).slice(0, 500)}`);
    let answer: { data?: { index: number; embedding: number[] }[] };
    try {
      answer = JSON.parse(body) as typeof answer;
    } catch {
      // The parser's message quotes a piece of the body, which redaction could no longer match.
      throw new Error('the embedding answer is not JSON');
    }
    const { data } = answer;
    if (data?.length !== texts.length) throw new Error('the embedding answer does not have one vector per text');
    return [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  };
}
