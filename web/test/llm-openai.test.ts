import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAiAdapter } from '../src/llm/openai.ts';
import { LlmError } from '../src/llm/adapter.ts';
import type { LlmEvent, LlmRequest, StreamFetch } from '../src/llm/adapter.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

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

const sse = (...events: object[]) => events.map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const completed = (extra: object = {}) => ({ type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 4480, output_tokens: 1118, input_tokens_details: { cached_tokens: 4460 } }, ...extra } });

function streamOf(text: string, size: number): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  let at = 0;
  return new ReadableStream({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + size));
      at += size;
    },
  });
}
function respond(status: number, body: string, headers: Record<string, string> = {}, chunk = 7) {
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  const fetchFn: StreamFetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    return { status, headers: { get: (n) => headers[n.toLowerCase()] ?? null }, body: streamOf(body, chunk), text: async () => body };
  };
  return { fetchFn, calls };
}
async function collect(it: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const signal = () => new AbortController().signal;

test('streams text deltas, then done with the usage; SSE lines split anywhere are reassembled', async () => {
  const body = sse({ type: 'response.created' }, { type: 'response.output_text.delta', delta: '{"engine"' }, { type: 'response.output_text.delta', delta: ':{}}' }, completed());
  for (const chunk of [1, 5, 64, 100000]) {
    const { fetchFn } = respond(200, body, {}, chunk);
    const events = await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1', apiKey: KEY }, fetchFn).generate(request, signal()));
    assert.deepEqual(events, [
      { type: 'text', text: '{"engine"' },
      { type: 'text', text: ':{}}' },
      { type: 'done', stopReason: 'end', usage: { inputTokens: 4480, cachedInputTokens: 4460, outputTokens: 1118 } },
    ]);
  }
});

test('request: Responses API, strict structured output, effort low, the stable prefix first, the key only in the header', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1/', apiKey: KEY }, fetchFn).generate(request, signal()));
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
  await collect(createOpenAiAdapter({ baseUrl: 'https://api.openai.com/v1' }, fetchFn).generate({ ...request, unconstrained: true }, signal()));
  const body = JSON.parse(calls[0]!.body);
  assert.deepEqual(body.text.format, { type: 'json_object' });
  assert.equal(calls[0]!.body.includes('synth_patch'), false);
});

test('the adapter declares the arrays shape', () => {
  assert.equal(createOpenAiAdapter({ baseUrl: 'x' }, respond(200, '').fetchFn).shape, 'arrays');
});

test('no key, no authorization header (a keyless compatible server)', async () => {
  const { fetchFn, calls } = respond(200, sse(completed()));
  await collect(createOpenAiAdapter({ baseUrl: 'http://localhost:11434/v1' }, fetchFn).generate(request, signal()));
  assert.equal('authorization' in calls[0]!.headers, false);
});

test('an incomplete response maps its reason to a stop reason', async () => {
  const incomplete = (reason: string) => sse({ type: 'response.output_text.delta', delta: '{' }, { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason }, usage: { input_tokens: 1, output_tokens: 4000 } } });
  const stop = async (body: string) => (await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, body).fetchFn).generate(request, signal()))).at(-1);
  assert.deepEqual(await stop(incomplete('max_output_tokens')), { type: 'done', stopReason: 'max_tokens', usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 4000 } });
  assert.equal(((await stop(incomplete('content_filter'))) as { stopReason: string }).stopReason, 'refusal');
});

test('a refusal in the stream ends as a refusal', async () => {
  const body = sse({ type: 'response.refusal.delta', delta: "I can't" }, { type: 'response.refusal.done', refusal: "I can't help with that." }, completed());
  const last = (await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, body).fetchFn).generate(request, signal()))).at(-1);
  assert.equal((last as { stopReason: string }).stopReason, 'refusal');
});

async function failure(status: number, body: string, headers: Record<string, string> = {}): Promise<LlmError> {
  try {
    await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(status, body, headers).fetchFn).generate(request, signal()));
  } catch (e) {
    assert.ok(e instanceof LlmError, String(e));
    return e;
  }
  throw new Error('expected a failure');
}

test('HTTP errors are typed: auth, rate limit with retry-after, schema rejected, other as network', async () => {
  assert.equal((await failure(401, '{"error":{"code":"invalid_api_key"}}')).kind, 'auth');
  assert.equal((await failure(403, '{}')).kind, 'auth');
  const limited = await failure(429, '{}', { 'retry-after': '3' });
  assert.equal(limited.kind, 'rate_limit');
  assert.equal(limited.retryAfterMs, 3000);
  assert.equal((await failure(400, '{"error":{"message":"Invalid schema for response_format \'synth_patch\': too complex","param":"text.format.schema"}}')).kind, 'schema_rejected');
  assert.equal((await failure(400, '{"error":{"message":"model not found"}}')).kind, 'network');
  assert.equal((await failure(503, 'oops')).kind, 'network');
});

test('an error inside the stream is typed too, and a thrown fetch is a network error', async () => {
  const inStream = sse({ type: 'response.output_text.delta', delta: '{' }, { type: 'response.failed', response: { error: { code: 'rate_limit_exceeded', message: 'slow down' } } });
  const e = await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, respond(200, inStream).fetchFn).generate(request, signal())).catch((x) => x);
  assert.ok(e instanceof LlmError);
  assert.equal(e.kind, 'rate_limit');

  const thrown: StreamFetch = async () => {
    throw new TypeError('Failed to fetch');
  };
  const n = await collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, thrown).generate(request, signal())).catch((x) => x);
  assert.ok(n instanceof LlmError);
  assert.equal(n.kind, 'network');
  assert.equal(n.message.includes(KEY), false);
});

test('an abort is not an LlmError: it propagates as the AbortError', async () => {
  const controller = new AbortController();
  const fetchFn: StreamFetch = async (_u, init) =>
    new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  const pending = collect(createOpenAiAdapter({ baseUrl: 'u', apiKey: KEY }, fetchFn).generate(request, controller.signal)).catch((x) => x);
  controller.abort();
  const e = await pending;
  assert.equal(e instanceof LlmError, false);
  assert.equal((e as Error).name, 'AbortError');
});
