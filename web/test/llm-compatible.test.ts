import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCompatibleAdapter } from '../src/llm/compatible.ts';
import type { LlmEvent, LlmRequest } from '../src/llm/adapter.ts';
import { collect, failure, respond, sse } from './support/sseFetch.ts';

const KEY = 'sk-or-KEY-123456';
const request: LlmRequest = {
  model: 'some/model',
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
const OPENROUTER = 'https://openrouter.ai/api/v1';
const OLLAMA = 'http://localhost:11434/v1';

const delta = (d: object, finish: string | null = null) => ({ choices: [{ index: 0, delta: d, finish_reason: finish }] });
const stopped = delta({}, 'stop');
const usage = { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 80 } };
const done = { type: 'done', stopReason: 'end', usage: { inputTokens: 100, cachedInputTokens: 80, outputTokens: 20 } };
const stopOf = (events: readonly LlmEvent[]) => {
  const last = events.at(-1);
  return last?.type === 'done' ? last.stopReason : undefined;
};
const run = (preset: Parameters<typeof createCompatibleAdapter>[1], baseUrl: string, fetchFn: ReturnType<typeof respond>['fetchFn'], r = request, apiKey?: string) =>
  collect(createCompatibleAdapter({ baseUrl, ...(apiKey ? { apiKey } : {}) }, preset, fetchFn), r);

test('streams content, takes the usage from the final chunk and ends once; comment lines are skipped', async () => {
  // OpenRouter sends keep-alive comments, and its usage chunk repeats the finish reason.
  const body = `: OPENROUTER PROCESSING\n\n${sse(delta({ role: 'assistant', content: '' }), delta({ content: '{"a"' }))}: OPENROUTER PROCESSING\n\n${sse(delta({ content: ':1}' }), stopped, { ...stopped, usage })}data: [DONE]\n\n`;
  for (const chunk of [1, 7, 100000]) {
    const events = await run('openrouter', OPENROUTER, respond(200, body, {}, chunk).fetchFn);
    assert.deepEqual(events, [{ type: 'text', text: '{"a"' }, { type: 'text', text: ':1}' }, done]);
  }
});

test('usage in a chunk of its own, with no choices, is read too', async () => {
  const events = await run('ollama', OLLAMA, respond(200, sse(stopped, { choices: [], usage })).fetchFn);
  assert.deepEqual(events, [done]);
});

test('request: Chat Completions, the stable prefix first, strict schema, the key only in the header', async () => {
  const { fetchFn, calls } = respond(200, sse(stopped));
  await run('openrouter', `${OPENROUTER}/`, fetchFn, request, KEY);
  assert.equal(calls[0]!.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0]!.headers.authorization, `Bearer ${KEY}`);
  assert.equal(calls[0]!.body.includes(KEY), false);
  assert.deepEqual(JSON.parse(calls[0]!.body), {
    model: 'some/model',
    messages: [
      { role: 'system', content: 'SYSTEM' },
      { role: 'user', content: 'EX-USER' },
      { role: 'assistant', content: 'EX-ASSISTANT' },
      { role: 'user', content: 'Prompt: a pad' },
    ],
    max_tokens: 4000,
    stream: true,
    response_format: { type: 'json_schema', json_schema: { name: 'synth_patch', strict: true, schema: request.schema } },
    reasoning: { effort: 'low' },
    provider: { require_parameters: true },
  });
});

test('a local server gets no key header, no OpenRouter fields, and is asked for usage', async () => {
  const { fetchFn, calls } = respond(200, sse(stopped));
  await run('ollama', OLLAMA, fetchFn);
  assert.equal('authorization' in calls[0]!.headers, false);
  const body = JSON.parse(calls[0]!.body);
  assert.equal(body.provider, undefined);
  assert.equal(body.reasoning, undefined);
  assert.deepEqual(body.stream_options, { include_usage: true });
});

test('a loopback base URL declares targetAddressSpace, any other does not', async () => {
  for (const [url, expected] of [[OLLAMA, 'loopback'], ['http://127.0.0.1:1234/v1', 'loopback'], ['https://localhost/v1', 'loopback'], [OPENROUTER, undefined], ['https://192.168.1.2/v1', undefined]] as const) {
    const { fetchFn, calls } = respond(200, sse(stopped));
    await run('custom', url, fetchFn);
    assert.equal(calls[0]!.targetAddressSpace, expected, url);
  }
});

test('unconstrained mode: plain JSON where the server supports it, and no format field where it does not', async () => {
  for (const [preset, format] of [['ollama', { type: 'json_object' }], ['llamacpp', { type: 'json_object' }], ['lmstudio', undefined], ['openrouter', undefined], ['custom', undefined]] as const) {
    const { fetchFn, calls } = respond(200, sse(stopped));
    await run(preset, OLLAMA, fetchFn, { ...request, unconstrained: true });
    const body = JSON.parse(calls[0]!.body);
    assert.deepEqual(body.response_format, format, preset);
    // Effort does not depend on the mode.
    assert.deepEqual(body.reasoning, preset === 'openrouter' ? { effort: 'low' } : undefined);
    assert.equal(calls[0]!.body.includes('synth_patch'), false);
  }
});

test('OpenRouter still requires parameters in unconstrained mode', async () => {
  const { fetchFn, calls } = respond(200, sse(stopped));
  await run('openrouter', OPENROUTER, fetchFn, { ...request, unconstrained: true });
  assert.deepEqual(JSON.parse(calls[0]!.body).provider, { require_parameters: true });
});

test('reasoning deltas are activity; length is max_tokens; a content filter or a refusal is a refusal', async () => {
  for (const field of ['reasoning', 'reasoning_content']) {
    const events = await run('custom', OLLAMA, respond(200, sse(delta({ [field]: 'hmm' }), delta({}, 'length'))).fetchFn);
    assert.deepEqual(events.map((e) => e.type), ['activity', 'done']);
    assert.equal(stopOf(events), 'max_tokens');
  }
  for (const body of [sse(delta({}, 'content_filter')), sse(delta({ refusal: 'no' }), stopped)]) {
    const events = await run('custom', OLLAMA, respond(200, body).fetchFn);
    assert.equal(stopOf(events), 'refusal');
  }
});

test('typed errors from the status', async () => {
  const cases = [
    [401, {}, 'auth'],
    [403, {}, 'auth'],
    // OpenRouter answers a moderation flag with 403: the key is fine.
    [403, { error: { message: 'flagged', metadata: { reasons: ['x'] } } }, 'network'],
    [402, { error: { message: 'Insufficient credits' } }, 'network'],
    [429, {}, 'rate_limit'],
    [400, { error: { message: 'Invalid JSON schema for response_format' } }, 'schema_rejected'],
    [400, { error: 'failed to convert JSON schema to grammar' }, 'schema_rejected'],
    [400, { error: { message: 'model not found' } }, 'network'],
    [404, { error: { message: 'No endpoints found that can handle the requested parameters.' } }, 'schema_rejected'],
    [503, { error: { message: 'No endpoints found that can handle the requested parameters.' } }, 'schema_rejected'],
    [404, { error: { message: 'No endpoints found for some/model.' } }, 'network'],
    [500, {}, 'network'],
  ] as const;
  for (const [status, body, kind] of cases) {
    const error = await failure(createCompatibleAdapter({ baseUrl: OPENROUTER, apiKey: KEY }, 'openrouter', respond(status, JSON.stringify(body)).fetchFn), { ...request, unconstrained: kind === 'schema_rejected' });
    assert.equal(error.kind, kind, `${status} ${JSON.stringify(body)}`);
    assert.equal(error.message.includes(KEY), false);
  }
});

test('OpenRouter: a model without reasoning is asked again without it before the schema is given up', async () => {
  const none = { status: 404, body: JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters.' } }) };
  const bodies: string[] = [];
  const fetchFn: ReturnType<typeof respond>['fetchFn'] = async (url, init) => {
    bodies.push(init.body);
    return respond(...(bodies.length === 1 ? ([none.status, none.body] as const) : ([200, sse(stopped)] as const))).fetchFn(url, init);
  };
  const events = await run('openrouter', OPENROUTER, fetchFn);
  assert.equal(events.at(-1)!.type, 'done');
  assert.equal(bodies.length, 2);
  assert.equal(JSON.parse(bodies[1]!).reasoning, undefined);
  assert.equal(JSON.parse(bodies[1]!).response_format.type, 'json_schema');
});

test('an error inside the stream is typed, and a stream with no finish reason is a failure', async () => {
  const fail = async (body: string) => (await failure(createCompatibleAdapter({ baseUrl: OPENROUTER }, 'openrouter', respond(200, body).fetchFn), request)).kind;
  assert.equal(await fail(sse({ error: { code: 429, message: 'slow down' }, choices: [{ delta: {}, finish_reason: 'error' }] })), 'rate_limit');
  assert.equal(await fail(sse({ error: { code: 502, message: 'bad' } })), 'network');
  assert.equal(await fail(sse(delta({}, 'error'))), 'network');
  assert.equal(await fail(sse(delta({ content: 'x' }))), 'network');
});

test('declares the fixed shape (no array lengths to enforce) and unenforced ranges', () => {
  const adapter = createCompatibleAdapter({ baseUrl: OLLAMA }, 'ollama', respond(200, '').fetchFn);
  assert.equal(adapter.shape, 'fixed');
  assert.equal(adapter.capabilities.rangesEnforced, false);
});

test('OpenRouter: its documented 503 for routing requirements counts as no endpoint, also in unconstrained mode', async () => {
  const body = JSON.stringify({ error: { code: 503, message: 'There is no available model provider that meets your routing requirements' } });
  for (const unconstrained of [false, true]) {
    const { fetchFn, calls } = respond(503, body);
    const error = await failure(createCompatibleAdapter({ baseUrl: OPENROUTER }, 'openrouter', fetchFn), { ...request, unconstrained });
    assert.equal(error.kind, 'schema_rejected');
    // Once with effort, once without.
    assert.deepEqual(calls.map((c) => 'reasoning' in JSON.parse(c.body)), [true, false]);
  }
});

test('only the provider\'s own words are kept apart to be shown; the app\'s are not', async () => {
  const textOf = async (status: number, body: string) => (await failure(createCompatibleAdapter({ baseUrl: OLLAMA }, 'custom', respond(status, body).fetchFn), request)).providerText;
  assert.equal(await textOf(402, JSON.stringify({ error: { message: 'Insufficient credits' } })), 'Insufficient credits');
  assert.equal(await textOf(500, ''), undefined);
  assert.equal(await textOf(200, sse({ error: { code: 502, message: 'upstream died' } })), 'upstream died');
  assert.equal(await textOf(200, sse({ error: { code: 502 } })), undefined);
  const down = createCompatibleAdapter({ baseUrl: OLLAMA }, 'ollama', async () => Promise.reject(new TypeError('Failed to fetch')));
  assert.equal((await failure(down, request)).providerText, undefined);
});

const withImage: LlmRequest = { ...request, image: { mediaType: 'image/jpeg', data: 'QUJD' } };

test('image: the final user message carries the text and an image_url data URL, also in unconstrained mode', async () => {
  for (const [preset, baseUrl] of [['openrouter', OPENROUTER], ['ollama', OLLAMA]] as const) {
    for (const unconstrained of [false, true]) {
      const { fetchFn, calls } = respond(200, sse(stopped));
      await run(preset, baseUrl, fetchFn, { ...withImage, unconstrained });
      const body = JSON.parse(calls[0]!.body);
      assert.deepEqual(body.messages.at(-1), { role: 'user', content: [{ type: 'text', text: 'Prompt: a pad' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }] });
      assert.equal(body.response_format?.type === 'json_schema', !unconstrained);
    }
  }
});

// Wordings from the documentation findings (secondary sources for OpenRouter), not measured.
test('image: a refusal is image_rejected and never schema_rejected, also for OpenRouter\'s 404 and 503 "no endpoints"', async () => {
  const cases = [
    ['openrouter', OPENROUTER, 404, { error: { message: 'No endpoints found that support image input' } }],
    ['openrouter', OPENROUTER, 503, { error: { message: 'No endpoints found that support image input' } }],
    ['openrouter', OPENROUTER, 400, { error: { code: 400, message: 'Model does not support image input', metadata: {} } }],
    ['ollama', OLLAMA, 500, { error: 'this model is missing data required for image input' }],
    ['custom', OLLAMA, 400, { error: { message: 'image input is not supported - hint: provide the mmproj file' } }],
  ] as const;
  for (const [preset, baseUrl, status, body] of cases) {
    for (const unconstrained of [false, true]) {
      const { fetchFn, calls } = respond(status, JSON.stringify(body));
      const error = await failure(createCompatibleAdapter({ baseUrl, apiKey: KEY }, preset, fetchFn), { ...withImage, unconstrained });
      assert.equal(error.kind, 'image_rejected', `${status} ${JSON.stringify(body)}`);
      // Not the "ask again without reasoning" path: the second request would be the same image refusal.
      assert.equal(calls.length, 1);
    }
  }
  // The same words without an image in the request are what they were before.
  const { fetchFn } = respond(404, JSON.stringify({ error: { message: 'No endpoints found that support image input' } }));
  assert.equal((await failure(createCompatibleAdapter({ baseUrl: OPENROUTER }, 'openrouter', fetchFn), request)).kind, 'schema_rejected');
});

test('image: a fault of this image or of the model name is not a missing capability', async () => {
  const cases = [
    [400, { error: { code: 400, message: 'image_too_large', metadata: {} } }],
    [400, { error: { message: 'The model `llama-3.2-11b-vision-preview` has been decommissioned' } }],
    [500, { error: { message: 'Failed to decode image' } }],
  ] as const;
  for (const [status, body] of cases) {
    const { fetchFn } = respond(status, JSON.stringify(body));
    const error = await failure(createCompatibleAdapter({ baseUrl: OPENROUTER }, 'openrouter', fetchFn), withImage);
    assert.notEqual(error.kind, 'image_rejected', JSON.stringify(body));
    assert.notEqual(error.kind, 'schema_rejected', JSON.stringify(body));
  }
});

test('image: the routing 404 that does not name the image stays a rejected schema', async () => {
  const { fetchFn } = respond(404, JSON.stringify({ error: { message: 'No endpoints found that can handle the requested parameters.' } }));
  assert.equal((await failure(createCompatibleAdapter({ baseUrl: OPENROUTER }, 'openrouter', fetchFn), withImage)).kind, 'schema_rejected');
});
