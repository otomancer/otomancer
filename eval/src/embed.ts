// The text embedding of the nearest-neighbour baseline. It lives in the harness and never ships in the app
// (docs/testing.md, Baselines). It is multilingual by choice of model: the Prompt set has seven languages and the
// factory Prompts are English.
import type { StreamFetch } from '../../web/src/llm/adapter.ts';

/** Texts in, one vector each, in order. The seam the tests replace. */
export type Embedder = (texts: readonly string[]) => Promise<number[][]>;

export const EMBED_URL = 'https://api.openai.com/v1';
export const EMBED_MODEL = 'text-embedding-3-small';

/** Any server with OpenAI's `/embeddings`: OpenAI itself, or a local one (Ollama, llama.cpp, LM Studio). */
export function httpEmbedder(config: { baseUrl: string; model: string; apiKey?: string }, fetchFn: StreamFetch): Embedder {
  return async (texts) => {
    const response = await fetchFn(`${config.baseUrl.replace(/\/+$/, '')}/embeddings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(config.apiKey !== undefined ? { authorization: `Bearer ${config.apiKey}` } : {}) },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: AbortSignal.timeout(60_000),
    });
    const body = await response.text();
    if (response.status !== 200) throw new Error(`the embedding call failed with status ${response.status}: ${body.slice(0, 500)}`);
    const data = (JSON.parse(body) as { data?: { index: number; embedding: number[] }[] }).data;
    if (data?.length !== texts.length) throw new Error('the embedding answer does not have one vector per text');
    return [...data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  };
}
