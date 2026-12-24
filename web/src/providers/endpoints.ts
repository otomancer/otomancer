// Saved OpenAI-compatible endpoints (docs/privacy.md, Providers and endpoints; Local runtimes): the presets, the rules
// for a base URL, and what "loopback" means. The list lives in Settings; a key lives in `keys` under the endpoint's id.

import { DEFAULT_MODEL } from './models.ts';

export const PRESET_IDS = ['openrouter', 'ollama', 'llamacpp', 'lmstudio', 'custom'] as const;
export type PresetId = (typeof PRESET_IDS)[number];
export const isPreset = (value: unknown): value is PresetId => PRESET_IDS.includes(value as PresetId);

export interface Preset {
  /** A brand name, not translated; empty for Custom, whose label is a message. */
  readonly name: string;
  readonly baseUrl: string;
  readonly keyRequired: boolean;
  /** Takes `response_format: json_object`, for unconstrained mode. */
  readonly jsonObject?: boolean;
  /** Routes each request among providers: it is told to require every parameter, and takes a reasoning effort. */
  readonly routes?: boolean;
  /** Tests a key on `GET /key`, with its limit and credit: the model list is public. */
  readonly testsKey?: boolean;
  /** Offers "Connect with OpenRouter" (OAuth PKCE). */
  readonly connects?: boolean;
  /** The model before one is chosen; without it, the first one the server lists. */
  readonly defaultModel?: string;
}

export const PRESETS: Readonly<Record<PresetId, Preset>> = {
  // OpenRouter lists many models and has no obvious first one: it starts on the OpenAI default's id there.
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', keyRequired: true, routes: true, testsKey: true, connects: true, defaultModel: `openai/${DEFAULT_MODEL.openai}` },
  ollama: { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', keyRequired: false, jsonObject: true },
  llamacpp: { name: 'llama.cpp', baseUrl: 'http://localhost:9931/v1', keyRequired: false, jsonObject: true },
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

/** Whether this browser takes `targetAddressSpace: 'loopback'`. The option is an enum in `RequestInit`: Chromium before it knew the value (a WebView2
 * runtime of the Plugin's Windows window) throws a TypeError at once, with no request made; browsers that do not know the option ignore it. */
let loopbackSpaceKnown: boolean | undefined;
/** Asks the browser again at the next call (for a test that stands in another browser). */
export const forgetLoopbackProbe = (): void => void (loopbackSpaceKnown = undefined);
function knowsLoopbackAddressSpace(): boolean {
  if (loopbackSpaceKnown !== undefined) return loopbackSpaceKnown;
  if (typeof Request === 'undefined') return (loopbackSpaceKnown = true);
  try {
    new Request('http://127.0.0.1/', { targetAddressSpace: 'loopback' } as RequestInit);
    loopbackSpaceKnown = true;
  } catch {
    loopbackSpaceKnown = false;
  }
  return loopbackSpaceKnown;
}

/** The extra `fetch` option for a loopback URL: Chrome then asks for the loopback permission instead of blocking. */
export const loopbackInit = (url: string): { targetAddressSpace?: 'loopback' } => (isLoopback(url) && knowsLoopbackAddressSpace() ? { targetAddressSpace: 'loopback' } : {});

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

/** What an endpoint is called on screen; `custom` is the translated word for a Custom one with no name. */
export const endpointName = (e: Endpoint, custom: string): string => e.name || PRESETS[e.preset].name || custom;

/**
 * Where an endpoint's key is filed in `keys`: under the endpoint and the origin it was saved for, so it cannot be
 * looked up for any other server, whatever this or another tab does to the URL, now or after a reload.
 */
export const keyIdOf = (e: Endpoint): string => `${e.id}@${parsed(e.baseUrl)?.origin ?? ''}`;

export const pointsToOpenRouter = (e: Endpoint): boolean => sameOrigin(e.baseUrl, PRESETS.openrouter.baseUrl);

/** Who the disclosure names for a server that is not on this computer: it follows the URL, never the preset. */
export const recipientOf = (e: Endpoint): string => (pointsToOpenRouter(e) ? PRESETS.openrouter.name : (parsed(e.baseUrl)?.host ?? ''));
