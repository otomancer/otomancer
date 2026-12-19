// The OpenAI adapter: the Responses API with strict structured output, streamed. The `arrays` shape (OpenAI enforces
// array lengths). Effort `low`; the stable prefix (system prompt, then the few-shot pairs) comes first and the variable
// user message last, with a `prompt_cache_key`, so repeat calls are served from the cache. The same wire format is what
// the spike measured (`.scratch/llm-synth/research/structured-output-spike.md`). The key goes in a header only.
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, AdapterConfig, LlmEvent, LlmRequest, StopReason, StreamFetch, Usage } from './adapter.ts';
import { sseData } from './sse.ts';

export const OPENAI_BASE_URL = 'https://api.openai.com/v1';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const asNumber = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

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
      { role: 'user', content: request.user },
    ],
    text: { format: request.unconstrained ? { type: 'json_object' } : { type: 'json_schema', name: request.schemaName, strict: true, schema: request.schema } },
    reasoning: { effort: request.effort },
    max_output_tokens: request.maxOutputTokens,
    prompt_cache_key: request.cacheKey,
    store: false,
    stream: true,
  });
}

/** Seconds (or an HTTP date) to milliseconds. */
function retryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function errorFromStatus(status: number, text: string, headers: { get(n: string): string | null }): LlmError {
  if (status === 401 || status === 403) return new LlmError('auth', `OpenAI rejected the key (HTTP ${status})`);
  if (status === 429) return new LlmError('rate_limit', 'OpenAI rate limit', retryAfter(headers.get('retry-after')));
  let message = '';
  let param = '';
  try {
    const error = (JSON.parse(text) as { error?: { message?: unknown; param?: unknown } }).error;
    message = typeof error?.message === 'string' ? error.message : '';
    param = typeof error?.param === 'string' ? error.param : '';
  } catch {
    // not JSON
  }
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
  const url = `${config.baseUrl.replace(/\/+$/, '')}/responses`;
  return {
    shape: 'arrays',
    async *generate(request, signal): AsyncGenerator<LlmEvent> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.apiKey) headers.authorization = `Bearer ${config.apiKey}`;
      let response;
      try {
        response = await fetchFn(url, { method: 'POST', headers, body: bodyOf(request), signal });
      } catch (e) {
        if (signal.aborted) throw e;
        throw new LlmError('network', 'The request to OpenAI failed (network or CORS)');
      }
      if (response.status < 200 || response.status >= 300) throw errorFromStatus(response.status, await response.text().catch(() => ''), response.headers);
      if (!response.body) throw new LlmError('network', 'OpenAI sent no stream');

      let refused = false;
      try {
        for await (const payload of sseData(response.body)) {
          let event: unknown;
          try {
            event = JSON.parse(payload);
          } catch {
            continue; // `[DONE]` and anything else that is not an event
          }
          if (!isObject(event)) continue;
          switch (event.type) {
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
      } catch (e) {
        if (e instanceof LlmError || signal.aborted) throw e;
        throw new LlmError('network', 'The stream from OpenAI broke off');
      }
      throw new LlmError('network', 'The stream from OpenAI ended without a result');
    },
  };
}
