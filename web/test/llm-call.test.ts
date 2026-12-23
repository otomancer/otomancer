import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { composeRequest, DIRECTIONS } from '../src/llm/compose.ts';
import { runCall } from '../src/llm/call.ts';
import type { MockStep } from '../src/llm/mock.ts';
import { GLASS_RAIN } from './support/glassRain.ts';

const make = (unconstrained: boolean) => composeRequest({ shape: 'arrays', model: 'm', prompt: 'p', direction: DIRECTIONS[0]!, unconstrained });
const ok = streamScript(GLASS_RAIN);
const waits: number[] = [];
const run = (scripts: readonly (readonly MockStep[])[], extra: Partial<Parameters<typeof runCall>[0]> = {}) => {
  waits.length = 0;
  const adapter = createMockAdapter(scripts);
  const result = runCall({ adapter, makeRequest: make, signal: new AbortController().signal, sleep: async (ms) => void waits.push(ms), ...extra });
  return { adapter, result };
};

const RETRIED: [string, MockStep[]][] = [
  ['invalid_json', [{ text: '{"engine":' }, { done: 'end' }]],
  ['runaway', [{ text: '{"a":' + ' '.repeat(70) }, { wait: 5000 }]],
  ['max_tokens', [{ text: '{' }, { done: 'max_tokens' }]],
  ['refusal', [{ done: 'refusal' }]],
  ['network', [{ error: 'network' }]],
  ['rate_limit', [{ error: 'rate_limit' }]],
];

for (const [failure, script] of RETRIED) {
  test(`${failure}: retried once, and a good second answer succeeds with retries 1`, async () => {
    const { adapter, result } = run([script, ok]);
    const r = await result;
    assert.ok(r.ok);
    assert.equal(r.retries, 1);
    assert.equal(adapter.requests.length, 2);
  });
  test(`${failure}: a second failure is final after exactly one retry`, async () => {
    const { adapter, result } = run([script, script, ok]);
    const r = await result;
    assert.equal(r.ok, false);
    assert.equal((r as { failure: string }).failure, failure);
    assert.equal(r.retries, 1);
    assert.equal(adapter.requests.length, 2);
  });
}

test('timeout is retried once', async () => {
  const { adapter, result } = run([[{ wait: 5000 }], ok], { limits: { firstTokenMs: 30, totalMs: 1000 } });
  const r = await result;
  assert.ok(r.ok);
  assert.equal(adapter.requests.length, 2);
});

test('a rate limit waits for the provider retry-after before the retry', async () => {
  const { result } = run([[{ error: 'rate_limit', retryAfterMs: 2500 }], ok]);
  assert.ok((await result).ok);
  assert.deepEqual(waits, [2500]);
  const capped = run([[{ error: 'rate_limit', retryAfterMs: 9_999_999 }], ok]);
  await capped.result;
  assert.deepEqual(waits, [30_000]);
});

test('auth is not retried', async () => {
  const { adapter, result } = run([[{ error: 'auth' }], ok]);
  const r = await result;
  assert.equal((r as { failure: string }).failure, 'auth');
  assert.equal(r.retries, 0);
  assert.equal(adapter.requests.length, 1);
});

test('a rejected schema switches to unconstrained output, reports it, and is not counted as the retry', async () => {
  let fellBack = 0;
  const { adapter, result } = run([[{ error: 'schema_rejected' }], ok], { onFallback: () => void fellBack++ });
  const r = await result;
  assert.ok(r.ok);
  assert.equal(r.unconstrained, true);
  assert.equal(r.retries, 0);
  assert.equal(fellBack, 1);
  assert.deepEqual(adapter.requests.map((q) => q.unconstrained), [false, true]);
  // the invalid-output retry still applies in that mode
  const again = run([[{ error: 'schema_rejected' }], [{ text: '{' }, { done: 'end' }], ok]);
  const r2 = await again.result;
  assert.ok(r2.ok);
  assert.equal(r2.retries, 1);
  assert.deepEqual(again.adapter.requests.map((q) => q.unconstrained), [false, true, true]);
});

test('a schema rejected even in unconstrained mode is final', async () => {
  const { adapter, result } = run([[{ error: 'schema_rejected' }]]);
  const r = await result;
  assert.equal((r as { failure: string }).failure, 'schema_rejected');
  assert.equal(adapter.requests.length, 2);
});

test('a model already known to reject the schema starts unconstrained (the flag, or the remembered setting)', async () => {
  const { adapter, result } = run([ok], { unconstrained: true });
  const r = await result;
  assert.ok(r.ok);
  assert.equal(r.unconstrained, true);
  assert.deepEqual(adapter.requests.map((q) => q.unconstrained), [true]);
});

test('Cancel during the retry wait aborts and throws', async () => {
  const c = new AbortController();
  const adapter = createMockAdapter([[{ error: 'rate_limit', retryAfterMs: 5000 }], ok]);
  const r = runCall({ adapter, makeRequest: make, signal: c.signal, sleep: (_ms, s) => new Promise((_, rej) => s.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError')))) });
  setTimeout(() => c.abort(), 10);
  await assert.rejects(r, { name: 'AbortError' });
});

test('usage is the sum over every attempt, so the record agrees with the spanned latency', async () => {
  const u = (n: number) => ({ inputTokens: n, cachedInputTokens: 1, outputTokens: n * 2 });
  const { result } = run([[{ text: '{' }, { done: 'end', usage: u(10) }], streamScript(GLASS_RAIN, { usage: u(5) })]);
  assert.deepEqual((await result).usage, { inputTokens: 15, cachedInputTokens: 2, outputTokens: 30 });
});

test('onAttempt sees every attempt, the retried one included', async () => {
  const seen: (string | true)[] = [];
  const { result } = run([[{ error: 'network' }], ok], { onAttempt: (a) => void seen.push(a.ok || a.failure) });
  await result;
  assert.deepEqual(seen, ['network', true]);
});

test('a refused image is final: no retry, no schema fallback, nothing to remember about the model', async () => {
  let fellBack = 0;
  const { adapter, result } = run([[{ error: 'image_rejected' }], ok], { onFallback: () => void fellBack++ });
  const r = await result;
  assert.equal((r as { failure: string }).failure, 'image_rejected');
  assert.equal(r.retries, 0);
  assert.equal(fellBack, 0);
  assert.equal(r.unconstrained, false);
  assert.equal(adapter.requests.length, 1);
});
