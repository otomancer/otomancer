// The OpenAI adapter: the Responses API with strict structured output, streamed. The `arrays` shape (OpenAI enforces
// array lengths). Effort `low`; the stable prefix (system prompt, then the few-shot pairs) comes first and the variable
// user message last, with a `prompt_cache_key`, so repeat calls are served from the cache. The same wire format is what
// the structured-output spike measured. The key goes in a header only.
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, AdapterConfig, LlmEvent, LlmRequest, StopReason, StreamFetch, Usage } from './adapter.ts';
import { asNumber, asString, endpoint, isObject, parseBody, postEvents, refusesImage, retryAfter } from './http.ts';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

function usageOf(response: unknown): Usage {
  const usage = isObject(response) ? response.usage : undefined;
  if (!isObject(usage)) return NO_USAGE;
  const details = isObject(usage.input_tokens_details) ? usage.input_tokens_details : {};
  return { inputTokens: asNumber(usage.input_tokens), cachedInputTokens: asNumber(details.cached_tokens), outputTokens: asNumber(usage.output_tokens) };
}

function bodyOf(request: LlmRequest): string {
  return JSON.stringify({
    model: request.model,
    input: [
      { role: 'system', content: request.system },
      ...request.examples.flatMap((e) => [
        { role: 'user', content: e.user },
        { role: 'assistant', content: e.assistant },
      ]),
      {
        role: 'user',
        content: request.image
          ? [
              { type: 'input_text', text: request.user },
              { type: 'input_image', image_url: `data:${request.image.mediaType};base64,${request.image.data}` },
            ]
          : request.user,
      },
    ],
    text: { format: request.unconstrained ? { type: 'json_object' } : { type: 'json_schema', name: request.schemaName, strict: true, schema: request.schema } },
    reasoning: { effort: request.effort },
    max_output_tokens: request.maxOutputTokens,
    prompt_cache_key: request.cacheKey,
    store: false,
    stream: true,
  });
}

function errorFromStatus(status: number, text: string, headers: { get(n: string): string | null }, hasImage: boolean): LlmError {
  if (status === 401 || status === 403) return new LlmError('auth', `OpenAI rejected the key (HTTP ${status})`);
  if (status === 429) return new LlmError('rate_limit', 'OpenAI rate limit', retryAfter(headers.get('retry-after')));
  const body = parseBody(text);
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const message = asString(error.message);
  const param = asString(error.param);
  if (status === 400 && hasImage && refusesImage(message)) return new LlmError('image_rejected', message || 'OpenAI does not accept the image');
  if (status === 400 && (/schema/i.test(message) || param.includes('schema') || param.includes('text.format'))) {
    return new LlmError('schema_rejected', message || 'OpenAI rejected the schema');
  }
  return new LlmError('network', `OpenAI answered HTTP ${status}${message ? `: ${message}` : ''}`);
}

function errorFromEvent(error: unknown): LlmError {
  const code = isObject(error) && typeof error.code === 'string' ? error.code : '';
  const message = isObject(error) && typeof error.message === 'string' ? error.message : 'OpenAI reported an error';
  if (code === 'rate_limit_exceeded') return new LlmError('rate_limit', message);
  if (code === 'invalid_api_key') return new LlmError('auth', message);
  return new LlmError('network', message);
}

export function createOpenAiAdapter(config: AdapterConfig, fetchFn: StreamFetch): Adapter {
  const url = endpoint(config.baseUrl, 'responses');
  return {
    shape: 'arrays',
    // No per-model list to go by for constrained output: a rejection switches the model (the fallback).
    capabilities: { rangesEnforced: true, images: true, caching: 'automatic', effortField: 'reasoning.effort', constrainedOutput: () => true },
    async *generate(request, signal): AsyncGenerator<LlmEvent> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
      let refused = false;
      const post = { provider: 'OpenAI', fetchFn, url, headers, body: bodyOf(request), signal, errorFromStatus: (status: number, text: string, h: { get(n: string): string | null }) => errorFromStatus(status, text, h, request.image !== undefined) };
      for await (const event of postEvents(post)) {
        switch (event.type) {
          case 'response.output_item.added':
            yield { type: 'activity' };
            break;
          case 'response.output_text.delta':
            if (typeof event.delta === 'string' && event.delta !== '') yield { type: 'text', text: event.delta };
            break;
          case 'response.refusal.delta':
          case 'response.refusal.done':
            refused = true;
            break;
          case 'response.completed':
          case 'response.incomplete': {
            const details = isObject(event.response) && isObject(event.response.incomplete_details) ? event.response.incomplete_details : {};
            const stopReason: StopReason = refused || details.reason === 'content_filter' ? 'refusal' : event.type === 'response.incomplete' ? 'max_tokens' : 'end';
            yield { type: 'done', stopReason, usage: usageOf(event.response) };
            return;
          }
          case 'response.failed':
            throw errorFromEvent(isObject(event.response) ? event.response.error : undefined);
          case 'error':
            throw errorFromEvent(event);
        }
      }
      throw new LlmError('network', 'The stream from OpenAI ended without a result');
    },
  };
}
