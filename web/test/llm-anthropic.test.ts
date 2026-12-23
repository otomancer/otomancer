import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnthropicAdapter } from '../src/llm/anthropic.ts';
import type { LlmRequest, StreamFetch } from '../src/llm/adapter.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { definition, llmJsonSchema } from '@otomancer/schema';
import { collect, failure, respond, sse } from './support/sseFetch.ts';

const KEY = 'sk-ant-test-KEY-123456';
const BASE = 'https://api.anthropic.com/v1';
const request: LlmRequest = {
  model: DEFAULT_MODEL.anthropic,
  effort: 'low',
  system: 'SYSTEM',
  examples: [
    { user: 'EX1-USER', assistant: 'EX1-ASSISTANT' },
    { user: 'EX2-USER', assistant: 'EX2-ASSISTANT' },
  ],
  user: 'Prompt: a pad',
  schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  schemaName: 'synth_patch',
  unconstrained: false,
  maxOutputTokens: 4000,
  cacheKey: 'contract-x',
};
const adapter = (fetchFn: StreamFetch) => createAnthropicAdapter({ baseUrl: BASE, apiKey: KEY }, fetchFn);

const start = { type: 'message_start', message: { usage: { input_tokens: 20, cache_creation_input_tokens: 30, cache_read_input_tokens: 4400, output_tokens: 1 } } };
const delta = (text: string) => ({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text } });
const end = (stopReason = 'end_turn') => [{ type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 1118 } }, { type: 'message_stop' }];
const usage = { inputTokens: 4450, cachedInputTokens: 4400, outputTokens: 1118 };

test('streams the text deltas, not the thinking, then done with the usage summed over the cache fields', async () => {
  const body = sse(
    start,
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 's' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'ping' },
    delta('{"engine"'),
    delta(':{}}'),
    ...end(),
  );
  for (const chunk of [1, 5, 64, 100000]) {
    assert.deepEqual(await collect(adapter(respond(200, body, {}, chunk).fetchFn), request), [
      // The thinking block opening: the model has started, though no text has.
      { type: 'activity' },
      { type: 'text', text: '{"engine"' },
      { type: 'text', text: ':{}}' },
      { type: 'done', stopReason: 'end', usage },
    ]);
  }
});

test('request: Messages API, browser-direct headers, the key only in its header, no sampling or thinking parameters', async () => {
  const { fetchFn, calls } = respond(200, sse(start, ...end()));
  await collect(createAnthropicAdapter({ baseUrl: `${BASE}/`, apiKey: KEY }, fetchFn), request);
  assert.equal(calls[0]!.url, 'https://api.anthropic.com/v1/messages');
  // Exactly the headers the browser preflight was checked with.
  assert.deepEqual(calls[0]!.headers, {
    'content-type': 'application/json',
    'x-api-key': KEY,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true',
  });
  assert.equal(calls[0]!.body.includes(KEY), false);
  const body = JSON.parse(calls[0]!.body);
  assert.deepEqual(Object.keys(body).sort(), ['max_tokens', 'messages', 'model', 'output_config', 'stream', 'system']);
  assert.equal(body.model, 'claude-sonnet-5-5');
  assert.equal(body.max_tokens, 4000);
  assert.equal(body.stream, true);
  assert.deepEqual(body.output_config, { format: { type: 'json_schema', schema: request.schema }, effort: 'low' });
});

test('cache markers close the system prompt and the few-shot pairs; the variable message is last and unmarked', async () => {
  const { fetchFn, calls } = respond(200, sse(start, ...end()));
  await collect(adapter(fetchFn), request);
  const body = JSON.parse(calls[0]!.body);
  const marked = (text: string) => [{ type: 'text', text, cache_control: { type: 'ephemeral' } }];
  assert.deepEqual(body.system, marked('SYSTEM'));
  assert.deepEqual(body.messages, [
    { role: 'user', content: 'EX1-USER' },
    { role: 'assistant', content: 'EX1-ASSISTANT' },
    { role: 'user', content: 'EX2-USER' },
    { role: 'assistant', content: marked('EX2-ASSISTANT') },
    { role: 'user', content: 'Prompt: a pad' },
  ]);
});

test('unconstrained mode sends no schema field, only the effort', async () => {
  const { fetchFn, calls } = respond(200, sse(start, ...end()));
  await collect(adapter(fetchFn), { ...request, unconstrained: true });
  assert.deepEqual(JSON.parse(calls[0]!.body).output_config, { effort: 'low' });
});

async function sentSchema(schema: Record<string, unknown>): Promise<any> {
  const { fetchFn, calls } = respond(200, sse(start, ...end()));
  await collect(adapter(fetchFn), { ...request, schema });
  return JSON.parse(calls[0]!.body).output_config.format.schema;
}

test('dialect: unsupported constraints move into the description, minItems above 1 is lowered, the rest is kept', async () => {
  const schema = {
    type: 'object',
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 24, description: 'Name.' },
      level: { type: 'number', description: 'Level.', minimum: 0, maximum: 1 },
      kind: { type: 'string', enum: ['a', 'b'] },
      pattern: {
        anyOf: [
          { type: 'null' },
          { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'integer', minimum: -24, maximum: 24 } } }, required: ['steps'], additionalProperties: false },
        ],
        description: 'Or null.',
      },
      slots: { type: 'array', minItems: 6, maxItems: 6, items: { type: 'boolean' } },
      none: { type: 'array', minItems: 0, items: { type: 'boolean' } },
    },
    required: ['name', 'level', 'kind', 'pattern', 'slots', 'none'],
    additionalProperties: false,
  };
  const original = structuredClone(schema);
  const sent = await sentSchema(schema);
  assert.deepEqual(schema, original, 'the request is not changed');
  assert.deepEqual(sent, {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Name. {minLength: 1, maxLength: 24}' },
      level: { type: 'number', description: 'Level. {minimum: 0, maximum: 1}' },
      kind: { type: 'string', enum: ['a', 'b'] },
      pattern: {
        anyOf: [
          { type: 'null' },
          {
            type: 'object',
            properties: { steps: { type: 'array', minItems: 1, items: { type: 'integer', description: '{minimum: -24, maximum: 24}' }, description: '{maxItems: 32}' } },
            required: ['steps'],
            additionalProperties: false,
          },
        ],
        description: 'Or null.',
      },
      slots: { type: 'array', minItems: 1, items: { type: 'boolean' }, description: '{minItems: 6, maxItems: 6}' },
      none: { type: 'array', minItems: 0, items: { type: 'boolean' } },
    },
    required: ['name', 'level', 'kind', 'pattern', 'slots', 'none'],
    additionalProperties: false,
  });
});

test('dialect: the real fixed schema, a Refinement included, keeps no keyword Anthropic rejects', async () => {
  for (const refinement of [false, true]) {
    const text = JSON.stringify(await sentSchema(llmJsonSchema(definition, 'fixed', { refinement })));
    assert.doesNotMatch(text, /"(minimum|maximum|exclusiveMinimum|exclusiveMaximum|multipleOf|minLength|maxLength|maxItems)":/);
    assert.doesNotMatch(text, /"minItems":(?![01][,}])/);
  }
});

test('stop reasons: max_tokens, a full context window as max_tokens, refusal', async () => {
  const stop = async (reason: string) => (await collect(adapter(respond(200, sse(start, delta('{'), ...end(reason))).fetchFn), request)).at(-1);
  assert.deepEqual(await stop('max_tokens'), { type: 'done', stopReason: 'max_tokens', usage });
  assert.deepEqual(await stop('model_context_window_exceeded'), { type: 'done', stopReason: 'max_tokens', usage });
  assert.deepEqual(await stop('refusal'), { type: 'done', stopReason: 'refusal', usage });
  assert.deepEqual(await stop('stop_sequence'), { type: 'done', stopReason: 'end', usage });
});

const errorBody = (type: string, message: string) => JSON.stringify({ type: 'error', error: { type, message } });
const httpFailure = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  failure(adapter(respond(status, errorBody(type, message), headers).fetchFn), request);

test('HTTP errors are typed: auth, rate limit with retry-after, everything else as network', async () => {
  assert.equal((await httpFailure(401, 'authentication_error', 'invalid x-api-key')).kind, 'auth');
  assert.equal((await httpFailure(403, 'permission_error', 'no access')).kind, 'auth');
  const limited = await httpFailure(429, 'rate_limit_error', 'slow down', { 'retry-after': '3' });
  assert.equal(limited.kind, 'rate_limit');
  assert.equal(limited.retryAfterMs, 3000);
  assert.equal((await httpFailure(529, 'overloaded_error', 'Overloaded')).kind, 'network');
  assert.equal((await httpFailure(504, 'timeout_error', 'timed out')).kind, 'timeout');
});

test('an organization that blocks browser calls is a network (CORS) failure, not a rejected key', async () => {
  const blocked = await httpFailure(401, 'authentication_error', 'CORS requests are not allowed for this Organization because of its settings.');
  assert.equal(blocked.kind, 'network');
  assert.match(blocked.message, /CORS/);
});

test('only a 400 about the schema is a rejected schema; other 400s must not switch the model to unconstrained mode', async () => {
  assert.equal((await httpFailure(400, 'invalid_request_error', 'Schema is too complex for compilation.')).kind, 'schema_rejected');
  assert.equal((await httpFailure(400, 'invalid_request_error', "output_config.format.schema: For 'object' type, 'additionalProperties' must be explicitly set to false")).kind, 'schema_rejected');
  assert.equal((await httpFailure(400, 'invalid_request_error', 'You have reached your specified API usage limits.')).kind, 'network');
  assert.equal((await httpFailure(400, 'invalid_request_error', 'output_config.effort: not supported by this model')).kind, 'network');
});

test('errors inside the stream are typed, and a stream that ends early is a network error', async () => {
  const inStream = (type: string) => failure(adapter(respond(200, sse(start, delta('{'), { type: 'error', error: { type, message: 'm' } })).fetchFn), request);
  assert.equal((await inStream('rate_limit_error')).kind, 'rate_limit');
  assert.equal((await inStream('authentication_error')).kind, 'auth');
  assert.equal((await inStream('overloaded_error')).kind, 'network');
  assert.equal((await inStream('timeout_error')).kind, 'timeout');
  assert.equal((await failure(adapter(respond(200, sse(start, delta('{'))).fetchFn), request)).kind, 'network');
});

test('a thrown fetch is a network error without the key; an abort stays an AbortError', async () => {
  const thrown: StreamFetch = async () => {
    throw new TypeError(`Failed to fetch ${KEY}`);
  };
  const e = await failure(adapter(thrown), request);
  assert.equal(e.kind, 'network');
  assert.equal(e.message.includes(KEY), false);

  const controller = new AbortController();
  const hanging: StreamFetch = async (_u, init) => new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const pending = collect(adapter(hanging), request, controller.signal).catch((x) => x);
  controller.abort();
  assert.equal((await pending).name, 'AbortError');
});

const withImage: LlmRequest = { ...request, image: { mediaType: 'image/jpeg', data: 'QUJD' } };

test('image: the final user message carries the image block, then the text, also in unconstrained mode', async () => {
  for (const unconstrained of [false, true]) {
    const { fetchFn, calls } = respond(200, sse(start, ...end()));
    await collect(adapter(fetchFn), { ...withImage, unconstrained });
    const body = JSON.parse(calls[0]!.body);
    assert.deepEqual(body.messages.at(-1), { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } }, { type: 'text', text: 'Prompt: a pad' }] });
    assert.equal(body.output_config.format === undefined, unconstrained);
  }
});

// No documented text for a refusal: the match is on the image words, not measured (docs/reference-image.md, findings).
test('image: a 400 about the image is image_rejected, tried before the schema match, and only when the request has an image', async () => {
  const refuse = (r: LlmRequest, message: string) => failure(adapter(respond(400, errorBody('invalid_request_error', message)).fetchFn), r);
  assert.equal((await refuse(withImage, 'This model does not support image input.')).kind, 'image_rejected');
  assert.equal((await refuse(withImage, 'messages.0.content.0.image: schema of the image block is wrong')).kind, 'image_rejected');
  assert.equal((await refuse(request, 'This model does not support image input.')).kind, 'network');
  assert.equal((await refuse(withImage, 'Schema is too complex for compilation.')).kind, 'schema_rejected');
});
