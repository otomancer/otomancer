import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, llmJsonSchema } from '@otomancer/schema';
import { createGeminiAdapter } from '../src/llm/gemini.ts';
import type { LlmRequest, StreamFetch } from '../src/llm/adapter.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { collect, failure, respond, sse } from './support/sseFetch.ts';

const KEY = 'AIza-test-KEY-123456';
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const request: LlmRequest = {
  model: DEFAULT_MODEL.gemini,
  effort: 'low',
  system: 'SYSTEM',
  examples: [{ user: 'EX-USER', assistant: 'EX-ASSISTANT' }],
  user: 'Prompt: a pad',
  schema: llmJsonSchema(definition, 'arrays'),
  schemaName: 'synth_patch',
  unconstrained: false,
  maxOutputTokens: 4000,
  cacheKey: 'contract-x',
};
const adapter = (fetchFn: StreamFetch) => createGeminiAdapter({ baseUrl: BASE, apiKey: KEY }, fetchFn);

const stepStart = (index: number, type: string) => ({ event_type: 'step.start', index, step: { type } });
const stepDelta = (index: number, delta: object) => ({ event_type: 'step.delta', index, delta });
const text = (t: string) => stepDelta(1, { type: 'text', text: t });
const completed = (status = 'completed') => ({
  event_type: 'interaction.completed',
  interaction: { status, usage: { total_input_tokens: 4480, total_cached_tokens: 4096, total_output_tokens: 1000, total_thought_tokens: 118 } },
});
const usage = { inputTokens: 4480, cachedInputTokens: 4096, outputTokens: 1118 };
const opening = [{ event_type: 'interaction.created', interaction: { status: 'in_progress' } }, stepStart(0, 'thought'), stepDelta(0, { type: 'thought_summary', content: { type: 'text', text: 'hmm' } }), { event_type: 'step.stop', index: 0 }, stepStart(1, 'model_output')];

test('streams the text of the model output, not the thoughts, then done; thought tokens count as output', async () => {
  const body = sse(...opening, text('{"engine"'), text(':{}}'), { event_type: 'step.stop', index: 1 }, completed()) + 'event: done\ndata: [DONE]\n\n';
  for (const chunk of [1, 5, 64, 100000]) {
    assert.deepEqual(await collect(adapter(respond(200, body, {}, chunk).fetchFn), request), [
      // One per step the model opens (thought, then output).
      { type: 'activity' },
      { type: 'activity' },
      { type: 'text', text: '{"engine"' },
      { type: 'text', text: ':{}}' },
      { type: 'done', stopReason: 'end', usage },
    ]);
  }
});

test('request: Interactions API, the schema as is, nothing stored, the key only in its header', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createGeminiAdapter({ baseUrl: `${BASE}/`, apiKey: KEY }, fetchFn), request);
  assert.equal(calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/interactions');
  // Nothing else: an `Api-Revision` header fails the browser's CORS preflight.
  assert.deepEqual(calls[0]!.headers, { 'content-type': 'application/json', 'x-goog-api-key': KEY });
  assert.equal(calls[0]!.body.includes(KEY), false);
  const step = (type: string, t: string) => ({ type, content: [{ type: 'text', text: t }] });
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    model: 'gemini-flash-latest',
    system_instruction: 'SYSTEM',
    input: [step('user_input', 'EX-USER'), step('model_output', 'EX-ASSISTANT'), step('user_input', 'Prompt: a pad')],
    response_format: { type: 'text', mime_type: 'application/json', schema: request.schema },
    generation_config: { max_output_tokens: 4000, thinking_level: 'low' },
    store: false,
    stream: true,
  });
});

test('unconstrained mode asks for plain JSON and sends no schema', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(adapter(fetchFn), { ...request, unconstrained: true });
  assert.deepEqual(JSON.parse(calls[0]!.body).response_format, { type: 'text', mime_type: 'application/json' });
});

test('an incomplete interaction is max_tokens, however it is announced; a failed one is an error', async () => {
  const last = async (...events: object[]) => (await collect(adapter(respond(200, sse(...opening, text('{'), ...events)).fetchFn), request)).at(-1);
  const max = { type: 'done', stopReason: 'max_tokens', usage };
  assert.deepEqual(await last(completed('incomplete')), max);
  assert.deepEqual(await last({ ...completed('incomplete'), event_type: 'interaction.incomplete' }), max);
  assert.deepEqual(await last({ event_type: 'interaction.status_update', status: 'incomplete' }), { ...max, usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } });
  for (const status of ['failed', 'cancelled', 'requires_action']) {
    assert.equal((await failure(adapter(respond(200, sse(completed(status))).fetchFn), request)).kind, 'network');
  }
});

test('a safety or policy block is a refusal, in the stream or as HTTP 400', async () => {
  const refusal = [{ type: 'done', stopReason: 'refusal', usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }];
  for (const code of ['safety', 'recitation', 'prohibited_content', 'spii', 'blocklist', 'language', 'content_blocked', 'jailbreak']) {
    const body = JSON.stringify({ error: { code, message: 'Request blocked.' } });
    assert.deepEqual(await collect(adapter(respond(400, body).fetchFn), request), refusal, code);
  }
  const inStream = sse({ event_type: 'error', error: { code: 'safety', message: 'Request blocked.' } });
  assert.deepEqual(await collect(adapter(respond(200, inStream).fetchFn), request), refusal);
});

test('an interaction that ends failed or incomplete with a blocked code in its errors is a refusal', async () => {
  for (const status of ['failed', 'incomplete']) {
    const end = { event_type: 'interaction.completed', interaction: { status, errors: [{ code: 'safety', message: 'Request blocked.' }] } };
    const events = await collect(adapter(respond(200, sse(end)).fetchFn), request);
    assert.deepEqual(events.at(-1), { type: 'done', stopReason: 'refusal', usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0 } }, status);
  }
});

const httpFailure = (status: number, body: unknown, headers: Record<string, string> = {}) => failure(adapter(respond(status, JSON.stringify(body), headers).fetchFn), request);
/** The `google.rpc` body, in an array, as the endpoint answers an invalid key today (seen on 2026-12-19). */
const rpc = (code: number, status: string, message: string, details: object[] = []) => [{ error: { code, status, message, details } }];
const flat = (code: string, message: string) => ({ error: { code, message } });

test('a rejected key is auth, in either error shape', async () => {
  const invalid = rpc(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' }]);
  assert.equal((await httpFailure(400, invalid)).kind, 'auth');
  assert.equal((await httpFailure(401, flat('authentication', 'API key expired'))).kind, 'auth');
  assert.equal((await httpFailure(403, rpc(403, 'PERMISSION_DENIED', 'no access'))).kind, 'auth');
});

test('a rate limit carries the wait, from the header or from RetryInfo', async () => {
  const header = await httpFailure(429, flat('rate_limit_exceeded', 'slow down'), { 'retry-after': '3' });
  assert.deepEqual([header.kind, header.retryAfterMs], ['rate_limit', 3000]);
  const detail = await httpFailure(429, rpc(429, 'RESOURCE_EXHAUSTED', 'quota', [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '13s' }]));
  assert.deepEqual([detail.kind, detail.retryAfterMs], ['rate_limit', 13000]);
});

test('400 INVALID_ARGUMENT about the schema is a rejected schema; other 400s are not', async () => {
  // Google's catch-all says nothing about the schema: a wrong request shape must not mark the model for good.
  assert.equal((await httpFailure(400, rpc(400, 'INVALID_ARGUMENT', 'Request contains an invalid argument.'))).kind, 'network');
  assert.equal((await httpFailure(400, flat('invalid_request', 'response_format.mime_type is not supported'))).kind, 'network');
  assert.equal((await httpFailure(400, rpc(400, 'INVALID_ARGUMENT', 'The specified schema produces a constraint that has too many states for serving.'))).kind, 'schema_rejected');
  assert.equal((await httpFailure(400, flat('invalid_request', 'response_format.schema is too complex'))).kind, 'schema_rejected');
  assert.equal((await httpFailure(400, rpc(400, 'FAILED_PRECONDITION', 'Billing is not enabled.'))).kind, 'network');
  assert.equal((await httpFailure(400, flat('invalid_request', 'thinking_level is not supported by this model'))).kind, 'network');
  assert.equal((await httpFailure(503, flat('service_unavailable', 'overloaded'))).kind, 'network');
  assert.equal((await httpFailure(504, flat('deadline_exceeded', 'too slow'))).kind, 'timeout');
});

test('errors inside the stream are typed; a stream that ends early and a thrown fetch are network errors', async () => {
  const inStream = (code: string) => failure(adapter(respond(200, sse(...opening, { event_type: 'error', error: { code, message: 'm' } })).fetchFn), request);
  assert.equal((await inStream('too_many_requests')).kind, 'rate_limit');
  assert.equal((await inStream('authentication')).kind, 'auth');
  assert.equal((await inStream('deadline_exceeded')).kind, 'timeout');
  assert.equal((await inStream('gateway_timeout')).kind, 'timeout');
  assert.equal((await inStream('api_error')).kind, 'network');
  assert.equal((await failure(adapter(respond(200, sse(...opening, text('{'))).fetchFn), request)).kind, 'network');
  const thrown: StreamFetch = async () => {
    throw new TypeError(`Failed to fetch ${KEY}`);
  };
  const e = await failure(adapter(thrown), request);
  assert.equal(e.kind, 'network');
  assert.equal(e.message.includes(KEY), false);
});

const withImage: LlmRequest = { ...request, image: { mediaType: 'image/jpeg', data: 'QUJD' } };

test('image: the last user_input step carries the image block and the text, also in unconstrained mode', async () => {
  for (const unconstrained of [false, true]) {
    const { fetchFn, calls } = respond(200, sse(completed()));
    await collect(adapter(fetchFn), { ...withImage, unconstrained });
    const body = JSON.parse(calls[0]!.body);
    // The place of the block inside `content` is inferred from the documentation, to be confirmed by the spike.
    assert.deepEqual(body.input.at(-1), { type: 'user_input', content: [{ type: 'image', data: 'QUJD', mime_type: 'image/jpeg' }, { type: 'text', text: 'Prompt: a pad' }] });
    assert.equal('schema' in body.response_format, !unconstrained);
  }
});

test('image: a 400 about the image is image_rejected, tried before the schema match, and only when the request has an image', async () => {
  const refuse = (r: LlmRequest, message: string) => failure(adapter(respond(400, JSON.stringify(rpc(400, 'INVALID_ARGUMENT', message))).fetchFn), r);
  assert.equal((await refuse(withImage, 'Image input modality is not enabled for models/x')).kind, 'image_rejected');
  assert.equal((await refuse(withImage, 'The schema cannot be used with image input')).kind, 'image_rejected');
  assert.equal((await refuse(request, 'Image input modality is not enabled for models/x')).kind, 'network');
  assert.equal((await refuse(withImage, 'The specified schema produces a constraint that has too many states for serving.')).kind, 'schema_rejected');
});
