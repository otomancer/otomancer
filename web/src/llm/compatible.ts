// The OpenAI-compatible adapter: Chat Completions, which OpenRouter, Ollama, llama.cpp and LM Studio all speak, with a
// configurable base URL (docs/generation-contract.md, Provider adapters). The preset only decides the dialect:
//
// - A preset that routes (OpenRouter) gets `provider.require_parameters`, so a request is routed only where every
//   parameter is honoured, and `reasoning.effort`.
// - The `fixed` shape, because array lengths are not enforced everywhere; ranges are not assumed to be either.
// - Unconstrained mode sends `json_object` only where the server is known to take it (Ollama, llama.cpp); elsewhere no
//   format at all, which for OpenRouter also lets a model without structured output be routed.
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, AdapterConfig, LlmEvent, LlmRequest, StopReason, StreamFetch, Usage } from './adapter.ts';
import { asNumber, asString, endpoint, isObject, parseBody, postEvents, refusesImage, retryAfter } from './http.ts';
import { PRESETS, loopbackInit } from '../providers/endpoints.ts';
import type { PresetId } from '../providers/endpoints.ts';

/** OpenRouter's answer when no provider takes every parameter of the request. */
const UNROUTABLE = /no endpoints found that|requested parameters|no available (model )?provider/i;

function bodyOf(preset: PresetId, request: LlmRequest, reasoning: boolean): string {
  const { routes, jsonObject } = PRESETS[preset];
  const format = !request.unconstrained
    ? { type: 'json_schema', json_schema: { name: request.schemaName, strict: true, schema: request.schema } }
    : jsonObject
      ? { type: 'json_object' }
      : undefined;
  return JSON.stringify({
    model: request.model,
    messages: [
      { role: 'system', content: request.system },
      ...request.examples.flatMap((e) => [
        { role: 'user', content: e.user },
        { role: 'assistant', content: e.assistant },
      ]),
      {
        role: 'user',
        content: request.image
          ? [
              { type: 'text', text: request.user },
              { type: 'image_url', image_url: { url: `data:${request.image.mediaType};base64,${request.image.data}` } },
            ]
          : request.user,
      },
    ],
    max_tokens: request.maxOutputTokens,
    stream: true,
    ...(format ? { response_format: format } : {}),
    // OpenRouter always sends the usage; the others only when asked.
    ...(routes ? {} : { stream_options: { include_usage: true } }),
    ...(routes && reasoning ? { reasoning: { effort: request.effort } } : {}),
    ...(routes ? { provider: { require_parameters: true } } : {}),
  });
}

/** `{ error: { message } }`, or `{ error: "message" }` as some local servers send. */
function errorBody(text: string): { message: string; moderated: boolean } {
  const body = parseBody(text);
  const error = isObject(body) ? body.error : undefined;
  if (typeof error === 'string') return { message: error, moderated: false };
  if (!isObject(error)) return { message: '', moderated: false };
  return { message: asString(error.message), moderated: isObject(error.metadata) && Array.isArray(error.metadata.reasons) };
}

function usageOf(usage: unknown): Usage | null {
  if (!isObject(usage)) return null;
  const details = isObject(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {};
  return { inputTokens: asNumber(usage.prompt_tokens), cachedInputTokens: asNumber(details.cached_tokens), outputTokens: asNumber(usage.completion_tokens) };
}

export function createCompatibleAdapter(config: AdapterConfig, preset: PresetId, fetchFn: StreamFetch): Adapter {
  const provider = PRESETS[preset].name || 'the endpoint';
  const { routes } = PRESETS[preset];
  const url = endpoint(config.baseUrl, 'chat/completions');

  /** `unroutable` marks OpenRouter's "no endpoints", which a request with fewer parameters may avoid. */
  const unroutable = new WeakSet<LlmError>();
  function errorFromStatus(status: number, text: string, headers: { get(n: string): string | null }, hasImage: boolean): LlmError {
    const { message, moderated } = errorBody(text);
    if (status === 401 || (status === 403 && !moderated)) return new LlmError('auth', `${provider} rejected the key (HTTP ${status})`);
    if (status === 429) return new LlmError('rate_limit', `${provider} rate limit`, retryAfter(headers.get('retry-after')));
    // An image refusal is tried first: OpenRouter's 404/503 "no endpoints found that support image input" would be
    // taken for a rejected schema, and a local server's refusal may be any 4xx or 500.
    if (hasImage && [400, 404, 415, 422, 500, 503].includes(status) && refusesImage(message)) return new LlmError('image_rejected', message, undefined, message);
    if (routes && (status === 404 || status === 503) && UNROUTABLE.test(message)) {
      // A 503 may as well be an outage of the model's providers.
      const error = new LlmError('schema_rejected', message, undefined, undefined, status === 503);
      unroutable.add(error);
      return error;
    }
    if (status === 400 && /schema|response_format|grammar/i.test(message)) return new LlmError('schema_rejected', message);
    return new LlmError('network', `${provider} answered HTTP ${status}${message ? `: ${message}` : ''}`, undefined, message || undefined);
  }

  function errorFromEvent(error: unknown): LlmError {
    const code = isObject(error) ? error.code : undefined;
    const own = isObject(error) ? asString(error.message) : '';
    const message = own || `${provider} reported an error`;
    if (code === 429) return new LlmError('rate_limit', message);
    if (code === 401) return new LlmError('auth', message);
    return new LlmError('network', message, undefined, own || undefined);
  }

  async function* attempt(request: LlmRequest, reasoning: boolean, signal: AbortSignal): AsyncGenerator<LlmEvent> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
    const post = { provider, fetchFn, url, headers, body: bodyOf(preset, request, reasoning), signal, errorFromStatus: (status: number, text: string, h: { get(n: string): string | null }) => errorFromStatus(status, text, h, request.image !== undefined), ...loopbackInit(url) };
    let finish = '';
    let refused = false;
    let usage = NO_USAGE;
    for await (const event of postEvents(post)) {
      if (event.error !== undefined && event.error !== null) throw errorFromEvent(event.error);
      usage = usageOf(event.usage) ?? usage;
      const choice = Array.isArray(event.choices) ? event.choices[0] : undefined;
      if (!isObject(choice)) continue;
      const delta = isObject(choice.delta) ? choice.delta : {};
      if (asString(delta.reasoning) !== '' || asString(delta.reasoning_content) !== '') yield { type: 'activity' };
      if (asString(delta.refusal) !== '') refused = true;
      const text = asString(delta.content);
      if (text !== '') yield { type: 'text', text };
      // The usage may still be coming, so the stream is read to its end.
      finish = asString(choice.finish_reason) || finish;
    }
    if (finish === '' || finish === 'error') throw new LlmError('network', `The stream from ${provider} ended without a result`);
    const stopReason: StopReason = refused || finish === 'content_filter' ? 'refusal' : finish === 'length' ? 'max_tokens' : 'end';
    yield { type: 'done', stopReason, usage };
  }

  return {
    shape: 'fixed',
    capabilities: { rangesEnforced: false, images: true, caching: 'automatic', effortField: routes ? 'reasoning.effort' : 'none', constrainedOutput: () => true },
    async *generate(request, signal) {
      try {
        yield* attempt(request, true, signal);
      } catch (e) {
        // A model without reasoning cannot be routed with `reasoning`. That costs no tokens, so ask again without it.
        if (!(e instanceof LlmError && unroutable.has(e))) throw e;
        yield* attempt(request, false, signal);
      }
    },
  };
}
