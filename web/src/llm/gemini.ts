// The Gemini adapter: the Interactions API (`generateContent` is legacy), streamed, with structured output. The schema
// goes as is, in the `arrays` shape (Gemini enforces array lengths and number ranges; it strips `maxLength`). Caching
// is implicit, so there are no markers. Nothing is stored on Google's side. The key goes in a header only, and no
// `Api-Revision` header is sent: it fails the browser's CORS preflight, and the `steps` schema is the only one left.
// Wire format checked against the Interactions API docs on 2026-12-19; not yet run with a real key.
import { LlmError, NO_USAGE } from './adapter.ts';
import type { Adapter, AdapterConfig, LlmEvent, LlmRequest, StreamFetch, StreamResponse, Usage } from './adapter.ts';
import { asNumber, asString, endpoint, isObject, parseBody, postEvents, refusesImage, retryAfter } from './http.ts';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const step = (type: 'user_input' | 'model_output', text: string) => ({ type, content: [{ type: 'text', text }] });
// The block is documented; its place in the `content` of a `user_input` step is inferred, to be confirmed by the spike.
const imageStep = (text: string, image: NonNullable<LlmRequest['image']>) => ({ type: 'user_input', content: [{ type: 'image', data: image.data, mime_type: image.mediaType }, { type: 'text', text }] });

function bodyOf(request: LlmRequest): string {
  return JSON.stringify({
    model: request.model,
    system_instruction: request.system,
    input: [...request.examples.flatMap((e) => [step('user_input', e.user), step('model_output', e.assistant)]), request.image ? imageStep(request.user, request.image) : step('user_input', request.user)],
    response_format: { type: 'text', mime_type: 'application/json', ...(request.unconstrained ? {} : { schema: request.schema }) },
    generation_config: { max_output_tokens: request.maxOutputTokens, thinking_level: request.effort },
    store: false,
    stream: true,
  });
}

function usageOf(interaction: Record<string, unknown>): Usage {
  const u = isObject(interaction.usage) ? interaction.usage : {};
  return {
    inputTokens: asNumber(u.total_input_tokens),
    cachedInputTokens: asNumber(u.total_cached_tokens),
    outputTokens: asNumber(u.total_output_tokens) + asNumber(u.total_thought_tokens),
  };
}

/** The codes of a safety or policy block: the provider's form of a refusal. */
const BLOCKED = new Set(['safety', 'recitation', 'language', 'prohibited_content', 'spii', 'blocklist', 'jailbreak', 'content_blocked']);
const RATE_LIMITED = new Set(['rate_limit_exceeded', 'quota_exceeded', 'too_many_requests']);
const REFUSED: Extract<LlmEvent, { type: 'done' }> = { type: 'done', stopReason: 'refusal', usage: NO_USAGE };

interface GeminiError {
  /** The Interactions API's snake_case code; empty in the `google.rpc` shape, whose `code` is the HTTP number. */
  readonly code: string;
  /** `google.rpc` status, for example `INVALID_ARGUMENT`. */
  readonly status: string;
  readonly message: string;
  readonly details: readonly Record<string, unknown>[];
}

/** Both error shapes: `{error: {code, message}}`, and the `google.rpc` one, which may come wrapped in an array. */
function errorOf(value: unknown): GeminiError {
  const body = Array.isArray(value) ? value[0] : value;
  const error = isObject(body) && isObject(body.error) ? body.error : {};
  const details = Array.isArray(error.details) ? error.details.filter(isObject) : [];
  return { code: asString(error.code), status: asString(error.status), message: asString(error.message), details };
}

/** By the error's code, for the errors that look the same over HTTP and inside a stream. */
function errorFromCode(code: string, message: string, retryAfterMs?: number): LlmError {
  if (code === 'authentication' || code === 'permission_denied') return new LlmError('auth', message);
  if (RATE_LIMITED.has(code)) return new LlmError('rate_limit', message, retryAfterMs);
  if (code === 'deadline_exceeded' || code === 'gateway_timeout') return new LlmError('timeout', message);
  return new LlmError('network', message);
}

/** `RetryInfo.retryDelay`, for example `13s`. */
function retryDelay(details: GeminiError['details']): number | undefined {
  const seconds = details.map((d) => /^([\d.]+)s$/.exec(asString(d.retryDelay))).find((m) => m !== null);
  return seconds ? Number(seconds[1]) * 1000 : undefined;
}

function errorFromStatus(status: number, text: string, headers: StreamResponse['headers'], hasImage: boolean): LlmError {
  const error = errorOf(parseBody(text));
  const said = `Gemini answered HTTP ${status}${error.message ? `: ${error.message}` : ''}`;
  // An invalid key answers 400, not 401.
  if (status === 401 || status === 403 || error.details.some((d) => d.reason === 'API_KEY_INVALID')) return new LlmError('auth', said);
  if (status === 429) return new LlmError('rate_limit', said, retryAfter(headers.get('retry-after')) ?? retryDelay(error.details));
  if (status === 504) return new LlmError('timeout', said);
  // A schema the model cannot serve is a 400 INVALID_ARGUMENT. Narrow on purpose (not the generic "invalid argument"):
  // this switches the model to unconstrained mode for good.
  // An image refusal is tried first, before the schema match, which would mark the model for good.
  if (status === 400 && hasImage && refusesImage(error.message)) return new LlmError('image_rejected', error.message);
  const invalid = error.status === 'INVALID_ARGUMENT' || error.code === 'invalid_request';
  if (status === 400 && invalid && /schema|too complex|too many states/i.test(error.message)) {
    return new LlmError('schema_rejected', error.message);
  }
  return errorFromCode(error.code, said);
}

export function createGeminiAdapter(config: AdapterConfig, fetchFn: StreamFetch): Adapter {
  const url = endpoint(config.baseUrl, 'interactions');
  return {
    shape: 'arrays',
    // No per-model list to go by for constrained output: a rejection switches the model (the fallback).
    capabilities: { rangesEnforced: true, images: true, caching: 'automatic', effortField: 'generation_config.thinking_level', constrainedOutput: () => true },
    async *generate(request, signal): AsyncGenerator<LlmEvent> {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (config.apiKey) headers['x-goog-api-key'] = config.apiKey;
      // Only the model's own output is the answer; other steps (thoughts) stream deltas too.
      const outputSteps = new Set<unknown>();
      let blocked = false;
      const statusError = (status: number, text: string, responseHeaders: StreamResponse['headers']): LlmError => {
        blocked = status === 400 && BLOCKED.has(errorOf(parseBody(text)).code);
        return errorFromStatus(status, text, responseHeaders, request.image !== undefined);
      };
      const events = postEvents({ provider: 'Gemini', fetchFn, url, headers, body: bodyOf(request), signal, errorFromStatus: statusError });
      try {
        for await (const event of events) {
          switch (event.event_type) {
            case 'step.start':
              if (isObject(event.step) && event.step.type === 'model_output') outputSteps.add(event.index);
              yield { type: 'activity' };
              break;
            case 'step.delta':
              if (outputSteps.has(event.index) && isObject(event.delta) && event.delta.type === 'text') {
                const delta = asString(event.delta.text);
                if (delta !== '') yield { type: 'text', text: delta };
              }
              break;
            // The end is announced by its own event, or by a status update with a final status.
            case 'interaction.completed':
            case 'interaction.incomplete':
            case 'interaction.failed':
            case 'interaction.status_update': {
              const interaction = isObject(event.interaction) ? event.interaction : event;
              const status = asString(interaction.status);
              if (status === 'in_progress') break;
              // A block also shows as a final status with the same codes in the interaction's `errors`.
              const errors = Array.isArray(interaction.errors) ? interaction.errors.filter(isObject) : [];
              if (errors.some((e) => BLOCKED.has(asString(e.code)))) {
                yield { ...REFUSED, usage: usageOf(interaction) };
                return;
              }
              if (status !== 'completed' && status !== 'incomplete') throw new LlmError('network', `Gemini ended the answer as ${status || 'unknown'}`);
              // `incomplete` is the output cap.
              yield { type: 'done', stopReason: status === 'incomplete' ? 'max_tokens' : 'end', usage: usageOf(interaction) };
              return;
            }
            case 'error': {
              const error = errorOf(event);
              if (BLOCKED.has(error.code)) {
                yield REFUSED;
                return;
              }
              throw errorFromCode(error.code, error.message || 'Gemini reported an error');
            }
          }
        }
      } catch (e) {
        if (!blocked) throw e;
        yield REFUSED;
        return;
      }
      throw new LlmError('network', 'The stream from Gemini ended without a result');
    },
  };
}
