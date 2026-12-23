// The Anthropic adapter: the Messages API, streamed, with JSON outputs (`output_config.format`, not a forced tool call,
// which current models reject). The `fixed` shape, because Anthropic cannot enforce `minItems` above 1. The stable
// prefix is closed by two cache markers: after the system prompt and after the few-shot pairs. The key goes in a header
// only. Wire format checked against the Messages API docs on 2026-12-19; not yet run with a real key.
import { LlmError } from './adapter.ts';
import type { Adapter, AdapterConfig, LlmEvent, LlmRequest, StopReason, StreamFetch, StreamResponse } from './adapter.ts';
import { asNumber, asString, endpoint, isObject, parseBody, postEvents, refusesImage, retryAfter } from './http.ts';

export const ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1';
const ANTHROPIC_VERSION = '2026-10-21';

// The schema dialect. Anthropic answers 400 to numeric, string and array-length constraints, except `minItems` of 0 or
// 1, so they are moved into the descriptions, as the SDK helpers do. `validation` still checks the real ranges.
const UNSUPPORTED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'maxItems'];

function translate(schema: unknown): unknown {
  if (!isObject(schema)) return schema;
  const out: Record<string, unknown> = {};
  const moved: string[] = [];
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED.includes(key)) moved.push(`${key}: ${String(value)}`);
    else if (key === 'minItems' && asNumber(value) > 1) {
      moved.push(`${key}: ${String(value)}`);
      out[key] = 1;
    } else if (key === 'properties' && isObject(value)) out[key] = Object.fromEntries(Object.entries(value).map(([name, s]) => [name, translate(s)]));
    else if (key === 'items') out[key] = translate(value);
    else if (key === 'anyOf' && Array.isArray(value)) out[key] = value.map(translate);
    else out[key] = value;
  }
  if (moved.length > 0) {
    const note = `{${moved.join(', ')}}`;
    out.description = typeof out.description === 'string' ? `${out.description} ${note}` : note;
  }
  return out;
}

/** A prompt-cache breakpoint: everything up to and including this block is the cached prefix. */
const marked = (text: string) => [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];

// No sampling parameters and no `thinking` field: current models reject both, and `effort` is the control.
function bodyOf(request: LlmRequest): string {
  const last = request.examples.length - 1;
  return JSON.stringify({
    model: request.model,
    max_tokens: request.maxOutputTokens,
    system: marked(request.system),
    messages: [
      ...request.examples.flatMap((e, i) => [
        { role: 'user', content: e.user },
        { role: 'assistant', content: i === last ? marked(e.assistant) : e.assistant },
      ]),
      {
        role: 'user',
        // The documented order: the image before the text.
        content: request.image ? [{ type: 'image', source: { type: 'base64', media_type: request.image.mediaType, data: request.image.data } }, { type: 'text', text: request.user }] : request.user,
      },
    ],
    output_config: {
      ...(request.unconstrained ? {} : { format: { type: 'json_schema', schema: translate(request.schema) } }),
      effort: request.effort,
    },
    stream: true,
  });
}

const STOP_REASONS: Readonly<Record<string, StopReason>> = { max_tokens: 'max_tokens', model_context_window_exceeded: 'max_tokens', refusal: 'refusal' };

/** The error object of an error body or of an in-stream `error` event. */
function errorOf(value: unknown): { type: string; message: string } {
  const error = isObject(value) && isObject(value.error) ? value.error : {};
  return { type: asString(error.type), message: asString(error.message) };
}

/** By the error's type, for the errors that look the same over HTTP and inside a stream. */
function errorFromType(type: string, message: string, retryAfterMs?: number): LlmError {
  if (type === 'authentication_error' || type === 'permission_error') return new LlmError('auth', message);
  if (type === 'rate_limit_error') return new LlmError('rate_limit', message, retryAfterMs);
  if (type === 'timeout_error') return new LlmError('timeout', message);
  return new LlmError('network', message);
}

function errorFromStatus(status: number, text: string, headers: StreamResponse['headers'], hasImage: boolean): LlmError {
  const { type, message } = errorOf(parseBody(text));
  const said = `Anthropic answered HTTP ${status}${message ? `: ${message}` : ''}`;
  // An organization setting that blocks browser calls answers 401, but the key is not at fault.
  if (message.startsWith('CORS requests are not allowed')) return new LlmError('network', said);
  if (status === 401 || status === 403) return errorFromType('authentication_error', said);
  if (status === 429) return errorFromType('rate_limit_error', said, retryAfter(headers.get('retry-after')));
  // An image refusal is tried first: it often looks like a rejected schema, and that would mark the model for good.
  if (status === 400 && hasImage && refusesImage(message)) return new LlmError('image_rejected', said);
  // Narrow on purpose: this switches the model to unconstrained mode for good, and 400 covers much else.
  if (status === 400 && /schema|output_config\.format/i.test(message)) return new LlmError('schema_rejected', message);
  return errorFromType(type, said);
}

export function createAnthropicAdapter(config: AdapterConfig, fetchFn: StreamFetch): Adapter {
  const url = endpoint(config.baseUrl, 'messages');
  return {
    shape: 'fixed',
    // Constrained output: the docs list JSON outputs as available on every model.
    capabilities: { rangesEnforced: false, images: true, caching: 'markers', effortField: 'output_config.effort', constrainedOutput: () => true },
    async *generate(request, signal): AsyncGenerator<LlmEvent> {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        // Anthropic's documented opt-in for calls made directly from a browser.
        'anthropic-dangerous-direct-browser-access': 'true',
      };
      if (config.apiKey) headers['x-api-key'] = config.apiKey;
      // The three token counts arrive with `message_start`; `message_delta` has the cumulative output count.
      let usage: Record<string, unknown> = {};
      let stop: unknown;
      for await (const event of postEvents({ provider: 'Anthropic', fetchFn, url, headers, body: bodyOf(request), signal, errorFromStatus: (status, text, h) => errorFromStatus(status, text, h, request.image !== undefined) })) {
        switch (event.type) {
          case 'message_start':
            if (isObject(event.message) && isObject(event.message.usage)) usage = event.message.usage;
            break;
          case 'content_block_start':
            // Only a thinking block: a text block's first delta follows at once.
            if (isObject(event.content_block) && event.content_block.type !== 'text') yield { type: 'activity' };
            break;
          case 'content_block_delta':
            if (isObject(event.delta) && event.delta.type === 'text_delta' && typeof event.delta.text === 'string' && event.delta.text !== '') yield { type: 'text', text: event.delta.text };
            break;
          case 'message_delta':
            if (isObject(event.delta)) stop = event.delta.stop_reason;
            if (isObject(event.usage)) usage = { ...usage, ...event.usage };
            break;
          case 'message_stop': {
            const cached = asNumber(usage.cache_read_input_tokens);
            const inputTokens = asNumber(usage.input_tokens) + asNumber(usage.cache_creation_input_tokens) + cached;
            const stopReason = STOP_REASONS[asString(stop)] ?? 'end';
            yield { type: 'done', stopReason, usage: { inputTokens, cachedInputTokens: cached, outputTokens: asNumber(usage.output_tokens) } };
            return;
          }
          case 'error': {
            const { type, message } = errorOf(event);
            throw errorFromType(type, message || 'Anthropic reported an error');
          }
        }
      }
      throw new LlmError('network', 'The stream from Anthropic ended without a result');
    },
  };
}
