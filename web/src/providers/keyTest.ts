// Test on save (docs/privacy.md, Connecting a provider): one authenticated call per provider that spends no tokens.
// The result is typed; the same call says which curated models the key can use. The key travels in a header, never
// in the URL. Browser access (CORS) of each call was checked on 2026-12-19 with a preflight from a foreign origin:
// every test endpoint answered with the headers it sends allowed (see docs/privacy.md).

import { CURATED_MODELS } from './models.ts';
import type { Provider } from './models.ts';

export type KeyTestResult =
  | { kind: 'ok'; usable: string[] }
  | { kind: 'rejected' }
  | { kind: 'network' }
  | { kind: 'blocked' };

export interface FetchResponseLike {
  status: number;
  text(): Promise<string>;
}
export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; targetAddressSpace?: 'loopback' }) => Promise<FetchResponseLike>;

interface Call {
  url: string;
  headers: Record<string, string>;
  /** The model ids in a successful body. */
  models(body: unknown): string[];
}

function call(provider: Provider, key: string): Call {
  switch (provider) {
    case 'anthropic':
      return {
        url: 'https://api.anthropic.com/v1/models',
        headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        models: (body) => ids(body, 'data', 'id'),
      };
    case 'openai':
      return { url: 'https://api.openai.com/v1/models', headers: { authorization: `Bearer ${key}` }, models: (body) => ids(body, 'data', 'id') };
    case 'gemini':
      return {
        url: 'https://generativelanguage.googleapis.com/v1beta/models',
        headers: { 'x-goog-api-key': key },
        models: (body) => ids(body, 'models', 'name').map((n) => n.replace(/^models\//, '')),
      };
  }
}

function ids(body: unknown, list: string, field: string): string[] {
  const items = (body as Record<string, unknown> | null)?.[list];
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const id = (item as Record<string, unknown> | null)?.[field];
    return typeof id === 'string' ? [id] : [];
  });
}

export async function testKey(provider: Provider, key: string, fetchFn: FetchLike): Promise<KeyTestResult> {
  const c = call(provider, key);
  let status: number;
  let text: string;
  try {
    const response = await fetchFn(c.url, { method: 'GET', headers: c.headers });
    status = response.status;
    text = await response.text().catch(() => '');
  } catch {
    return { kind: 'network' };
  }
  if (status >= 200 && status < 300) {
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // an unreadable body still proves the key works
    }
    const listed = new Set(c.models(body));
    return { kind: 'ok', usable: CURATED_MODELS[provider].filter((model) => listed.has(model)) };
  }
  // Organizations with zero data retention (or similar) refuse browser calls with a message that says so. The docs give
  // it a 401; a 403 with the same message counts too.
  if (provider === 'anthropic' && (status === 401 || status === 403) && text.includes('CORS requests are not allowed')) return { kind: 'blocked' };
  if (status === 401 || status === 403) return { kind: 'rejected' };
  if (provider === 'gemini' && status === 400 && text.includes('API_KEY_INVALID')) return { kind: 'rejected' };
  return { kind: 'network' };
}
