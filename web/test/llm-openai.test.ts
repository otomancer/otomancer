import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiAdapter } from '../src/llm/openai.ts';
import { LlmError } from '../src/llm/adapter.ts';
import type { LlmRequest, StreamFetch } from '../src/llm/adapter.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { collect, failure, respond, sse } from './support/sseFetch.ts';

const KEY = 'sk-test-KEY-123456';
const request: LlmRequest = {
  model: DEFAULT_MODEL.openai,
  effort: 'low',
  system: 'SYSTEM',
  examples: [{ user: 'EX-USER', assistant: 'EX-ASSISTANT' }],
  user: 'Prompt: a pad',
  schema: { type: 'object', properties: {} },
  schemaName: 'synth_patch',
  unconstrained: false,
  maxOutputTokens: 4000,
  cacheKey: 'contract-x',
};

const completed = (extra: object = {}) => ({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 4480, output_tokens: 1118, input_tokens_details: { cached_tokens: 4460 } }, ...extra } });


test('streams text deltas, then done with the usage; SSE lines split anywhere are reassembled', async () => {
  const body = sse({ type: 'response.created' }, { type: 'response.output_text.delta', delta: '{"engine"' }, { type: 'response.output_text.delta', delta: ':{}}' }, completed());
  for (const chunk of [1, 5, 64, 100000]) {
    const { fetchFn } = respond(200, body, {}, chunk);
    const events = await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1', apiKey: KEY }, fetchFn), request);
    assert.deepEqual(events, [
      { type: 'text', text: '{"engine"' },
      { type: 'text', text: ':{}}' },
      { type: 'done', stopReason: 'end', usage: { inputTokens: 4480, cachedInputTokens: 4460, outputTokens: 1118 } },
    ]);
  }
});

test('request: Responses API, strict structured output, effort low, the stable prefix first, the key only in the header', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1/', apiKey: KEY }, fetchFn), request);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://api.openai.com/v1/responses');
  assert.equal(calls[0]!.headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0]!.url.includes(KEY), false);
  assert.equal(calls[0]!.body.includes(KEY), false);
  const body = JSON.parse(calls[0]!.body);
  assert.equal(body.model, DEFAULT_MODEL.openai);
  assert.equal(body.stream, true);
  assert.equal(body.store, false);
  assert.deepEqual(body.reasoning, { effort: 'low' });
  assert.equal(body.max_output_tokens, 4000);
  assert.equal(body.prompt_cache_key, 'contract-x');
  assert.deepEqual(body.text.format, { type: 'json_schema', name: 'synth_patch', strict: true, schema: request.schema });
  assert.deepEqual(body.input, [
    { role: 'system', content: 'SYSTEM' },
    { role: 'user', content: 'EX-USER' },
    { role: 'assistant', content: 'EX-ASSISTANT' },
    { role: 'user', content: 'Prompt: a pad' },
  ]);
});

test('unconstrained mode asks for plain JSON and sends no schema field', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1' }, fetchFn), { ...request, unconstrained: true });
  const body = JSON.parse(calls[0]!.body);
  assert.deepEqual(body.text.format, { type: 'json_object' });
  assert.equal(calls[0]!.body.includes('synth_patch'), false);
});

test('a reasoning item opening is activity', async () => {
  const body = sse({ type: 'response.output_item.added', item: { type: 'reasoning' } }, completed());
  const events = await collect(createOpenAiAdapter({ baseUrl: 'u' }, respond(200, body).fetchFn), request);
  assert.deepEqual(events[0], { type: 'activity' });
});

test('the adapter declares the arrays shape', () => {
  assert.equal(createOpenAiAdapter({ baseUrl: 'x' }, respond(200, '').fetchFn).shape, 'arrays');
});

test('no key, no authorization header (a keyless compatible server)', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createOpenAiAdapter({ baseUrl: 'http://localhost:11434/v1' }, fetchFn), request);
  assert.equal('authorization' in calls[0]!.headers, false);
});

test('an incomplete response maps its reason to a stop reason', async () => {
  const incomplete = (reason: string) => sse({ type: 'response.output_text.delta', delta: '{' }, { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason }, usage: { input_tokens: 1, output_tokens: 4000 } } });
  const stop = async (body: string) => (await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, body).fetchFn), request)).at(-1);
  assert.deepEqual(await stop(incomplete('max_output_tokens')), { type: 'done', stopReason: 'max_tokens', usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 4000 } });
  assert.equal(((await stop(incomplete('content_filter'))) as { stopReason: string }).stopReason, 'refusal');
});

test('a refusal in the stream ends as a refusal', async () => {
  const body = sse({ type: 'response.refusal.delta', delta: "I can't" }, { type: 'response.refusal.done', refusal: "I can't help with that." }, completed());
  const last = (await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, body).fetchFn), request)).at(-1);
  assert.equal((last as { stopReason: string }).stopReason, 'refusal');
});

const httpFailure = (status: number, body: string, headers: Record<string, string> = {}) =>
  failure(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(status, body, headers).fetchFn), request);

test('HTTP errors are typed: auth, rate limit with retry-after, schema rejected, other as network', async () => {
  assert.equal((await httpFailure(401, '{"error":{"code":"invalid_api_key"}}')).kind, 'auth');
  assert.equal((await httpFailure(403, '{}')).kind, 'auth');
  const limited = await httpFailure(429, '{}', { 'retry-after': '3' });
  assert.equal(limited.kind, 'rate_limit');
  assert.equal(limited.retryAfterMs, 3000);
  assert.equal((await httpFailure(400, '{"error":{"message":"Invalid schema for response_format \'synth_patch\': too complex","param":"text.format.schema"}}')).kind, 'schema_rejected');
  assert.equal((await httpFailure(400, '{"error":{"message":"model not found"}}')).kind, 'network');
  assert.equal((await httpFailure(503, 'oops')).kind, 'network');
});

test('an error inside the stream is typed too, and a thrown fetch is a network error', async () => {
  const inStream = sse({ type: 'response.output_text.delta', delta: '{' }, { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'slow down' } } });
  const e = await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, inStream).fetchFn), request).catch((x) => x);
  assert.ok(e instanceof LlmError);
  assert.equal(e.kind, 'rate_limit');

  const thrown: StreamFetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const n = await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, thrown), request).catch((x) => x);
  assert.ok(n instanceof LlmError);
  assert.equal(n.kind, 'network');
  assert.equal(n.message.includes(KEY), false);
});

test('an abort is not an LlmError: it propagates as the AbortError', async () => {
  const controller = new AbortController();
  const fetchFn: StreamFetch = async (_u, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const pending = collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, fetchFn), request, controller.signal).catch((x) => x);
  controller.abort();
  const e = await pending;
  assert.equal(e instanceof LlmError, false);
  assert.equal((e as Error).name, 'AbortError');
});

test('an image goes in the final user message as input_text and input_image with a data URL; text-only content stays a string', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  const adapter = createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1', apiKey: KEY }, fetchFn);
  await collect(adapter, { ...request, image: { mediaType: 'image/jpeg', data: 'QUJD' } });
  const input = JSON.parse(calls[0]!.body).input;
  assert.deepEqual(input.at(-1), { role: 'user', content: [{ type: 'input_text', text: 'Prompt: a pad' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' }] });
  assert.equal(input.slice(0, -1).every((m: { content: unknown }) => typeof m.content === 'string'), true);
  assert.equal(adapter.capabilities.images, true);
});

const withImage: LlmRequest = { ...request, image: { mediaType: 'image/jpeg', data: 'QUJD' } };

test('image: the final user message carries the text and the image, also in unconstrained mode', async () => {
  for (const unconstrained of [false, true]) {
    const { fetchFn, calls } = respond(200, sse(completed()));
    await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, fetchFn), { ...withImage, unconstrained });
    const body = JSON.parse(calls[0]!.body);
    assert.deepEqual(body.input.at(-1), { role: 'user', content: [{ type: 'input_text', text: 'Prompt: a pad' }, { type: 'input_image', image_url: 'data:image/jpeg;base64,QUJD' }] });
    assert.equal(body.text.format.type, unconstrained ? 'json_object' : 'json_schema');
  }
});

// The wording is from forum reports, not measured (docs/reference-image.md, findings); the spike is unrun.
test('image: a 400 about image input is image_rejected, not a rejected schema, and only when the request has an image', async () => {
  const body = '{"error":{"message":"Invalid content type. image_url is only supported by certain models.","type":"invalid_request_error"}}';
  const refused = await failure(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(400, body).fetchFn), withImage);
  assert.equal(refused.kind, 'image_rejected');
  // An image refusal that mentions the schema parameter is still an image refusal: tried first.
  const both = '{"error":{"message":"This model does not support image inputs with text.format schema","param":"text.format"}}';
  assert.equal((await failure(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(400, both).fetchFn), withImage)).kind, 'image_rejected');
  assert.equal((await failure(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(400, body).fetchFn), request)).kind, 'network');
  assert.equal((await failure(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(400, '{"error":{"message":"Invalid schema for response_format","param":"text.format.schema"}}').fetchFn), withImage)).kind, 'schema_rejected');
});
