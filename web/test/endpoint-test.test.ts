import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loopbackDenied, testEndpoint } from '../src/providers/endpointTest.ts';
import { newEndpoint } from '../src/providers/endpoints.ts';

type Answer = { status: number; body?: unknown } | Error;
function fake(answers: Record<string, Answer>) {
  const calls: { url: string; headers: Record<string, string>; method: string; targetAddressSpace?: string }[] = [];
  const fetchFn = async (url: string, init?: { headers?: Record<string, string>; method?: string; targetAddressSpace?: string }) => {
    calls.push({ url, headers: init?.headers ?? {}, method: init?.method ?? 'GET', ...(init?.targetAddressSpace ? { targetAddressSpace: init.targetAddressSpace } : {}) });
    const a = answers[url] ?? { status: 404 };
    if (a instanceof Error) throw a;
    return { status: a.status, text: async () => JSON.stringify(a.body ?? {}) };
  };
  return { fetchFn, calls };
}
const models = (...ids: string[]) => ({ status: 200, body: { object: 'list', data: ids.map((id) => ({ id })) } });

test('a local runtime: GET /v1/models over loopback, no key header, and the installed models', async () => {
  const { fetchFn, calls } = fake({ 'http://localhost:11434/v1/models': models('qwen3:8b', 'gemma4') });
  assert.deepEqual(await testEndpoint(newEndpoint('ollama', '1'), null, fetchFn), { kind: 'ok', models: ['gemma4', 'qwen3:8b'] });
  assert.deepEqual(calls, [{ url: 'http://localhost:11434/v1/models', headers: {}, method: 'GET', targetAddressSpace: 'loopback' }]);
});

test('OpenRouter: the key is tested on /key, which gives its limit and credit; the models fill the menu', async () => {
  const { fetchFn, calls } = fake({
    'https://openrouter.ai/api/v1/key': { status: 200, body: { data: { limit: 5, limit_remaining: 4.25, usage: 0.75 } } },
    'https://openrouter.ai/api/v1/models': models('a/b'),
  });
  assert.deepEqual(await testEndpoint(newEndpoint('openrouter', '1'), 'sk-or-1', fetchFn), { kind: 'ok', models: ['a/b'], credit: { limit: 5, remaining: 4.25 } });
  assert.equal(calls[0]!.url, 'https://openrouter.ai/api/v1/key');
  assert.equal(calls[0]!.headers.authorization, 'Bearer sk-or-1');
  assert.equal(calls[0]!.targetAddressSpace, undefined);
});

test('OpenRouter: no limit is null, and a failing model list does not fail the key', async () => {
  const { fetchFn } = fake({ 'https://openrouter.ai/api/v1/key': { status: 200, body: { data: { limit: null, limit_remaining: null } } }, 'https://openrouter.ai/api/v1/models': new TypeError('x') });
  assert.deepEqual(await testEndpoint(newEndpoint('openrouter', '1'), 'k', fetchFn), { kind: 'ok', models: [], credit: { limit: null, remaining: null } });
});

test('typed results: rejected key, and network for anything else', async () => {
  const url = 'http://localhost:1234/v1/models';
  const run = async (answer: Answer) => (await testEndpoint(newEndpoint('lmstudio', '1'), 'k', fake({ [url]: answer }).fetchFn)).kind;
  assert.equal(await run({ status: 401 }), 'rejected');
  assert.equal(await run({ status: 403 }), 'rejected');
  assert.equal(await run({ status: 500 }), 'network');
  assert.equal(await run(new TypeError('Failed to fetch')), 'network');
  // Something answered, but it is not a model list: the URL is wrong.
  assert.equal(await run({ status: 200, body: { hello: 1 } }), 'network');
});

test('the loopback permission: denied only when the browser says so, never by the legacy name', async () => {
  const asked: string[] = [];
  const permissions = (state: string) => ({ query: async (d: { name: string }) => (asked.push(d.name), { state }) });
  assert.equal(await loopbackDenied(permissions('denied')), true);
  assert.equal(await loopbackDenied(permissions('prompt')), false);
  assert.equal(await loopbackDenied({ query: async () => Promise.reject(new TypeError('unknown name')) }), false);
  assert.equal(await loopbackDenied(undefined), false);
  assert.deepEqual(asked, ['loopback-network', 'loopback-network']);
});
