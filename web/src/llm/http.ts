// What the adapters share: one streamed POST, the provider's events as objects, and the typed errors of the transport.
// The status and error bodies differ per provider, so each adapter maps them itself.
import { LlmError } from './adapter.ts';
import type { StreamFetch, StreamResponse } from './adapter.ts';
import { sseData } from './sse.ts';

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asNumber = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
export const asString = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The endpoint under a base URL, whether or not that ends in a slash. */
export const endpoint = (baseUrl: string, path: string): string => `${baseUrl.replace(/\/+$/, '')}/${path}`;

/** An error body as JSON; `undefined` when it is not. */
export function parseBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Seconds (or an HTTP date) to milliseconds. */
export function retryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export interface StreamedPost {
  /** The provider's name, for messages. Nothing from the request is ever put in a message: it holds the key. */
  readonly provider: string;
  readonly fetchFn: StreamFetch;
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
  readonly signal: AbortSignal;
  /** Set for a loopback URL (Chrome's Local Network Access). */
  readonly targetAddressSpace?: 'loopback';
  /** The typed error of a non-2xx answer. */
  readonly errorFromStatus: (status: number, text: string, headers: StreamResponse['headers']) => LlmError;
}

/**
 * The events of one streamed call, as parsed JSON objects (`[DONE]` and other non-events are skipped). A broken or
 * refused connection is a `network` error; an abort through `signal` stays the platform's `AbortError`. A consumer that
 * reaches the final event returns; running out of events is for it to report.
 */
export async function* postEvents(post: StreamedPost): AsyncGenerator<Record<string, unknown>> {
  const { provider, signal } = post;
  let response: StreamResponse;
  try {
    response = await post.fetchFn(post.url, { method: 'POST', headers: post.headers, body: post.body, signal, ...(post.targetAddressSpace ? { targetAddressSpace: post.targetAddressSpace } : {}) });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new LlmError('network', `The request to ${provider} failed (network or CORS)`);
  }
  if (response.status < 200 || response.status >= 300) throw post.errorFromStatus(response.status, await response.text().catch(() => ''), response.headers);
  if (!response.body) throw new LlmError('network', `${provider} sent no stream`);
  try {
    for await (const payload of sseData(response.body)) {
      let event: unknown;
      try {
        event = JSON.parse(payload);
      } catch {
        continue;
      }
      if (isObject(event)) yield event;
    }
  } catch (e) {
    if (signal.aborted) throw e;
    throw new LlmError('network', `The stream from ${provider} broke off`);
  }
}

const IMAGE_WORDS = /image|vision|multimodal|mmproj/i;
/**
 * Words of an error that is about something else than a missing capability: this image (too large, malformed, wrong
 * type, not decodable), the model's name or availability (`gpt-image-1`, a decommissioned `-vision-` model), or the
 * account and the service (quota, load). None of these is cured by a model that takes images, nor by dropping the image.
 */
const NOT_A_CAPABILITY =
  /too[ _](large|big|small)|exceed|maximum|\bmb\b|dimension|resolution|invalid[ _]image|malformed|corrupt|(could not|couldn't|unable to|failed to|cannot) (process|decode|load|read|download|fetch|parse)|image_not_found|not found|decommission|deprecat|does not exist|media[ _]type|mime|(image|file)[ _]format|base64|quota|rate limit|credit|billing|overload|capacity|time(d )?out/i;

/**
 * Whether a provider's error text says the model does not take the image of the request. Wordings are from the
 * documentation findings (docs/reference-image.md), not measured: the match is on the image words, minus the errors
 * about this image, the model's name or the service. The schema's `imageReading` field is dropped first, so a rejected schema that
 * names it is not an image word. An adapter tries it before any schema match, only for a request
 * that carried an image. A false match gives one failure card that blames the model; a miss falls to the generic
 * network failure (or, where the message names the schema, to a rejected schema).
 */
export const refusesImage = (message: string): boolean =>
  IMAGE_WORDS.test(message.replace(/imageReading/g, '')) && !NOT_A_CAPABILITY.test(message);
