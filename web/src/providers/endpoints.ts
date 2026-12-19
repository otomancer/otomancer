// Saved OpenAI-compatible endpoints (docs/privacy.md, Providers and endpoints; Local runtimes): the presets, the rules
// for a base URL, and what "loopback" means. The list lives in Settings; a key lives in `keys` under the endpoint's id.

export const PRESET_IDS = ['openrouter', 'ollama', 'llamacpp', 'lmstudio', 'custom'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const isPreset = (value: unknown): value is PresetId => PRESET_IDS.includes(value as PresetId);

export interface Preset {
  /** A brand name, not translated; empty for Custom, whose label is a message. */
  readonly name: string;
  readonly baseUrl: string;
  readonly keyRequired: boolean;
}

export const PRESETS: Readonly<Record<PresetId, Preset>> = {
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyRequired: true },
  ollama: { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', keyRequired: false },
  llamacpp: { name: 'llama.cpp', baseUrl: 'http://localhost:9931/v1', keyRequired: false },
  lmstudio: { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', keyRequired: false },
  custom: { name: '', baseUrl: '', keyRequired: false },
};

export interface Endpoint {
  /** `endpoint:<random>`: the id of the provider setting, of its model and of its key. */
  readonly id: string;
  readonly preset: PresetId;
  readonly name: string;
  readonly baseUrl: string;
}

export const ENDPOINT_PREFIX = 'endpoint:';

function parsed(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

/** The two hosts the CSP allows over plain HTTP, and what `localhost` resolves to. */
export function isLoopback(url: string): boolean {
  const host = parsed(url)?.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** The extra `fetch` option for a loopback URL: Chrome then asks for the loopback permission instead of blocking. */
export const loopbackInit = (url: string): { targetAddressSpace?: 'loopback' } => (isLoopback(url) ? { targetAddressSpace: 'loopback' } : {});

/** `insecure`: plain HTTP to another host. `extras`: credentials, a query or a fragment in the URL. */
export type BaseUrlProblem = 'invalid' | 'insecure' | 'extras';

export function checkBaseUrl(url: string): BaseUrlProblem | null {
  const u = parsed(url.trim());
  if (u === null || (u.protocol !== 'https:' && u.protocol !== 'http:')) return 'invalid';
  if (u.username !== '' || u.password !== '' || u.search !== '' || u.hash !== '') return 'extras';
  // `connect-src` allows plain HTTP to these two only.
  if (u.protocol === 'http:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return 'insecure';
  return null;
}

export const newEndpoint = (preset: PresetId, random: string): Endpoint => ({ id: `${ENDPOINT_PREFIX}${random}`, preset, name: PRESETS[preset].name, baseUrl: PRESETS[preset].baseUrl });

/** A key follows its endpoint to a new URL only on the same origin, so it is never sent to another host. */
export function sameOrigin(a: string, b: string): boolean {
  const origin = parsed(a)?.origin;
  return origin !== undefined && origin === parsed(b)?.origin;
}

/** The stored list, keeping only well-formed endpoints (and only the fields of one). */
export function sanitizeEndpoints(value: unknown): Endpoint[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, Endpoint>();
  for (const item of value) {
    const e = item as Partial<Record<keyof Endpoint, unknown>> | null;
    if (typeof e?.id !== 'string' || !e.id.startsWith(ENDPOINT_PREFIX) || !isPreset(e.preset)) continue;
    if (typeof e.name !== 'string' || typeof e.baseUrl !== 'string' || checkBaseUrl(e.baseUrl) !== null || out.has(e.id)) continue;
    out.set(e.id, { id: e.id, preset: e.preset, name: e.name, baseUrl: e.baseUrl });
  }
  return [...out.values()];
}
