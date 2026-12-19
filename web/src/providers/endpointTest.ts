// Test on save for a saved endpoint (docs/privacy.md, Connecting a provider): a token-free call with a typed result.
// A local runtime or custom server lists its models (`GET /v1/models`, which fills the model menu); OpenRouter tests
// the key on `GET /api/v1/key`, which also gives its limit and remaining credit, since its model list is public.

import { PRESETS, loopbackInit } from './endpoints.ts';
import type { Endpoint } from './endpoints.ts';
import type { FetchLike } from './keyTest.ts';
import { endpoint as urlOf } from '../llm/http.ts';

/** In USD; `null` means no limit. */
export interface Credit {
  readonly limit: number | null;
  readonly remaining: number | null;
}

export type EndpointTestResult = { kind: 'ok'; models: string[]; credit?: Credit } | { kind: 'rejected' } | { kind: 'network' };

/** A test under way, or its result; `denied`: the failure is Chrome's loopback permission. */
export type EndpointStatus = 'testing' | (EndpointTestResult & { denied?: boolean });

type Answer = { kind: 'ok'; body: unknown } | { kind: 'rejected' } | { kind: 'network' };

async function get(url: string, key: string | null, fetchFn: FetchLike): Promise<Answer> {
  try {
    const response = await fetchFn(url, { method: 'GET', headers: key ? { authorization: `Bearer ${key}` } : {}, ...loopbackInit(url) });
    if (response.status === 401 || response.status === 403) return { kind: 'rejected' };
    if (response.status < 200 || response.status >= 300) return { kind: 'network' };
    return { kind: 'ok', body: JSON.parse(await response.text()) };
  } catch {
    return { kind: 'network' };
  }
}

function modelIds(body: unknown): string[] | null {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) return null;
  return data.flatMap((m) => (typeof (m as { id?: unknown } | null)?.id === 'string' ? [(m as { id: string }).id] : [])).sort();
}

const money = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

export async function testEndpoint(target: Endpoint, key: string | null, fetchFn: FetchLike): Promise<EndpointTestResult> {
  const list = urlOf(target.baseUrl, 'models');
  if (!PRESETS[target.preset].testsKey) {
    const answer = await get(list, key, fetchFn);
    if (answer.kind !== 'ok') return answer;
    const models = modelIds(answer.body);
    return models === null ? { kind: 'network' } : { kind: 'ok', models };
  }
  const answer = await get(urlOf(target.baseUrl, 'key'), key, fetchFn);
  if (answer.kind !== 'ok') return answer;
  const data = (answer.body as { data?: { limit?: unknown; limit_remaining?: unknown } } | null)?.data;
  const listed = await get(list, key, fetchFn);
  return { kind: 'ok', models: (listed.kind === 'ok' && modelIds(listed.body)) || [], credit: { limit: money(data?.limit), remaining: money(data?.limit_remaining) } };
}

/** The slice of the Permissions API this needs. */
export interface PermissionsLike {
  query(descriptor: { name: string }): Promise<{ state: string }>;
}

/**
 * Whether Chrome's loopback permission is denied, to explain a failed local call. Browsers that do not know the name
 * throw: that is "not known to be denied". The older combined name is never queried (old Chrome crashes on it).
 */
export async function loopbackDenied(permissions: PermissionsLike | undefined): Promise<boolean> {
  try {
    return (await permissions?.query({ name: 'loopback-network' }))?.state === 'denied';
  } catch {
    return false;
  }
}
