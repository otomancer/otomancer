import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testKey } from '../src/providers/keyTest.ts';
import { CURATED_MODELS, DEFAULT_MODEL, isCurated, PROVIDERS } from '../src/providers/models.ts';

interface Call {
  url: string;
  headers: Record<string, string>;
  method: string;
}
function fake(response: { status: number; body?: unknown } | Error) {
  const calls: Call[] = [];
  const fetchFn = async (url: string, init?: { headers?: Record<string, string>; method?: string }) => {
    calls.push({ url, headers: init?.headers ?? {}, method: init?.method ?? 'GET' });
    if (response instanceof Error) throw response;
    return { status: response.status, ok: response.status < 300, text: async () => (typeof response.body === 'string' ? response.body : JSON.stringify(response.body ?? {})) };
  };
  return { fetchFn, calls };
}

test('Anthropic: GET /v1/models with the browser-access header, and nothing in the URL', async () => {
  const { fetchFn, calls } = fake({ status: 200, body: { data: [{ id: 'claude-sonnet-5-5' }, { id: 'claude-other' }] } });
  const result = await testKey('anthropic', 'sk-ant-1', fetchFn);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://api.anthropic.com/v1/models');
  assert.equal(calls[0]!.method, 'GET');
  assert.equal(calls[0]!.headers['x-api-key'], 'sk-ant-1');
  assert.equal(calls[0]!.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.ok(calls[0]!.headers['anthropic-version']);
  assert.deepEqual(result, { kind: 'ok', usable: [] }); // no Anthropic model is curated: untested (ticket 34)
});

test('OpenAI: GET /v1/models with a bearer token; the curated models the key can use are reported', async () => {
  const { fetchFn, calls } = fake({ status: 200, body: { data: [{ id: 'gpt-6.2-sol' }, { id: 'gpt-6-luna' }] } });
  const result = await testKey('openai', 'sk-1', fetchFn);
  assert.equal(calls[0]!.url, 'https://api.openai.com/v1/models');
  assert.equal(calls[0]!.headers.authorization, 'Bearer sk-1');
  assert.deepEqual(result, { kind: 'ok', usable: ['gpt-6.2-sol'] });
});

test('Gemini: GET /v1beta/models with the key in a header; model ids lose their "models/" prefix', async () => {
  const { fetchFn, calls } = fake({ status: 200, body: { models: [{ name: `models/${DEFAULT_MODEL.gemini}` }] } });
  const result = await testKey('gemini', 'AIza1', fetchFn);
  assert.equal(calls[0]!.url, 'https://generativelanguage.googleapis.com/v1beta/models');
  assert.equal(calls[0]!.headers['x-goog-api-key'], 'AIza1');
  assert.equal(calls[0]!.url.includes('AIza1'), false);
  assert.deepEqual(result, { kind: 'ok', usable: [] }); // no Gemini model is curated: untested (ticket 34)
});

test('a success whose body is unreadable is still ok, with no model information', async () => {
  const { fetchFn } = fake({ status: 200, body: 'not json' });
  assert.deepEqual(await testKey('openai', 'k', fetchFn), { kind: 'ok', usable: [] });
});

test('401 and 403 are "key rejected"; Gemini says an invalid key with a 400', async () => {
  assert.deepEqual(await testKey('openai', 'k', fake({ status: 401 }).fetchFn), { kind: 'rejected' });
  assert.deepEqual(await testKey('gemini', 'k', fake({ status: 403 }).fetchFn), { kind: 'rejected' });
  assert.deepEqual(
    await testKey('gemini', 'k', fake({ status: 400, body: { error: { details: [{ reason: 'API_KEY_INVALID' }] } } }).fetchFn),
    { kind: 'rejected' },
  );
});

test('the Anthropic docs answer a blocked organization with a 401: the CORS message makes it "blocked", not "rejected"', async () => {
  const body = { type: 'error', error: { type: 'authentication_error', message: 'CORS requests are not allowed for this Organization because of its settings.' } };
  assert.deepEqual(await testKey('anthropic', 'k', fake({ status: 401, body }).fetchFn), { kind: 'blocked' });
});

test('an Anthropic 403 that talks about browser or CORS access is "blocked by organization"', async () => {
  const body = { type: 'error', error: { type: 'forbidden', message: 'CORS requests are not allowed for this Organization' } };
  assert.deepEqual(await testKey('anthropic', 'k', fake({ status: 403, body }).fetchFn), { kind: 'blocked' });
  assert.deepEqual(await testKey('anthropic', 'k', fake({ status: 401 }).fetchFn), { kind: 'rejected' });
});

test('a fetch that throws (CORS, offline) is "network"; so is any other failing status', async () => {
  assert.deepEqual(await testKey('openai', 'k', fake(new TypeError('Failed to fetch')).fetchFn), { kind: 'network' });
  assert.deepEqual(await testKey('openai', 'k', fake({ status: 503 }).fetchFn), { kind: 'network' });
});

test('only the evaluated default is curated; anything else is untested', () => {
  assert.equal(DEFAULT_MODEL.openai, 'gpt-6.2-sol');
  assert.equal(DEFAULT_MODEL.anthropic, 'claude-sonnet-5-5');
  assert.deepEqual(CURATED_MODELS.openai, [DEFAULT_MODEL.openai]);
  assert.deepEqual(CURATED_MODELS.anthropic, []);
  assert.deepEqual(CURATED_MODELS.gemini, []);
  assert.equal(isCurated('anthropic', DEFAULT_MODEL.anthropic), false);
  assert.equal(isCurated('openai', 'gpt-6.2-sol'), true);
  assert.equal(isCurated('openai', 'gpt-6-luna'), false);
  assert.equal(isCurated('openai', 'claude-sonnet-5-5'), false);
});
