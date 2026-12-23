import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch, patchToLlm } from '@otomancer/schema';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { composeRequest, DIRECTIONS } from '../src/llm/compose.ts';
import { runVariation } from '../src/llm/variation.ts';
import { GLASS_RAIN } from './support/glassRain.ts';
import type { Progress } from '../src/llm/parser.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const request = composeRequest({ shape: 'arrays', model: DEFAULT_MODEL.openai, prompt: 'glassy rain', direction: DIRECTIONS[0]! });
const signal = () => new AbortController().signal;
const usage = { inputTokens: 4480, cachedInputTokens: 4460, outputTokens: 1118 };

test('a streamed answer becomes a validated Patch with Macro positions 0, the Explanation and the usage', async () => {
  const adapter = createMockAdapter([streamScript(GLASS_RAIN, { size: 4, usage })]);
  const progress: Progress[] = [];
  const result = await runVariation({ adapter, request, signal: signal(), onProgress: (p) => progress.push(p) });
  assert.ok(result.ok);
  assert.equal(result.patch.name, 'Glass Rain');
  assert.equal(result.patch.engine.oscA.table, 'glass');
  assert.deepEqual(result.patch.macros.map((m) => m.value), [0, 0, 0, 0]);
  assert.deepEqual(result.patch.macros.map((m) => m.name), ['Shimmer', 'Drizzle', 'Thaw', 'Hush']);
  assert.equal(result.patch.pattern.mode, 'off');
  assert.match(result.explanation, /glassy tables/);
  assert.deepEqual(result.report, []);
  assert.deepEqual(result.usage, usage);
  assert.ok(result.latencyMs >= 0);
  // progress: monotone, ends at 83, and stages arrive in order
  assert.equal(progress.at(-1)!.engineValues, 83);
  assert.deepEqual([...new Set(progress.map((p) => p.stage))], ['engine', 'macros', 'pattern', 'explanation']);
  assert.ok(progress.every((p, i) => i === 0 || p.engineValues >= progress[i - 1]!.engineValues));
});

test('the LLM path repairs and reports: an out-of-range value is clamped, an over-long Macro name cut, a duplicate target dropped', async () => {
  const llm = JSON.parse(GLASS_RAIN);
  llm.engine.filter.cutoff = 99999;
  llm.macros[0].name = 'X'.repeat(30);
  llm.macros[1].targets.push({ ...llm.macros[1].targets[0] });
  const adapter = createMockAdapter([streamScript(JSON.stringify(llm))]);
  const result = await runVariation({ adapter, request, signal: signal() });
  assert.ok(result.ok);
  assert.equal(result.patch.engine.filter.cutoff, 20000);
  assert.equal(result.patch.macros[0]!.name.length, 24);
  assert.equal(result.patch.macros[1]!.targets.length, 2);
  assert.deepEqual(result.report.map((c) => c.kind).sort(), ['clamped', 'deduplicated', 'truncated']);
});

test('a pattern of null is the default minimal Pattern; a real Pattern is kept', async () => {
  const init = initPatch(definition);
  const withArp = patchToLlm(definition, { ...init, pattern: { ...init.pattern, mode: 'arp' } }, 'arrays', 'x') as { name: string };
  withArp.name = 'N';
  const r = await runVariation({ adapter: createMockAdapter([streamScript(JSON.stringify(withArp))]), request, signal: signal() });
  assert.ok(r.ok);
  assert.equal(r.patch.pattern.mode, 'arp');
});

async function failureOf(script: Parameters<typeof createMockAdapter>[0]) {
  const r = await runVariation({ adapter: createMockAdapter(script), request, signal: signal() });
  assert.equal(r.ok, false);
  return r as Extract<typeof r, { ok: false }>;
}

test('failures are classified, and nothing partial is produced', async () => {
  assert.equal((await failureOf([[{ text: '{"engine":' }, { done: 'end' }]])).failure, 'invalid_json');
  assert.equal((await failureOf([streamScript('not json')])).failure, 'invalid_json');
  const missing = JSON.parse(GLASS_RAIN);
  delete missing.explanation;
  assert.equal((await failureOf([streamScript(JSON.stringify(missing))])).failure, 'invalid_json');
  const badEnum = JSON.parse(GLASS_RAIN);
  badEnum.engine.oscA.table = 'nope';
  const e = await failureOf([streamScript(JSON.stringify(badEnum))]);
  assert.equal(e.failure, 'invalid_json');
  assert.match(e.message ?? '', /engine\.oscA\.table/);
  assert.equal((await failureOf([[{ text: GLASS_RAIN.slice(0, 200) }, { done: 'max_tokens' }]])).failure, 'max_tokens');
  assert.equal((await failureOf([[{ done: 'refusal' }]])).failure, 'refusal');
  for (const kind of ['auth', 'rate_limit', 'network', 'schema_rejected', 'timeout'] as const) {
    assert.equal((await failureOf([[{ text: '{' }, { error: kind }]])).failure, kind);
  }
});

test('an abort propagates as an abort, not as a failure', async () => {
  const controller = new AbortController();
  const adapter = createMockAdapter([[{ text: '{' }, { wait: 5000 }, { done: 'end' }]]);
  const pending = runVariation({ adapter, request, signal: controller.signal }).catch((e) => e);
  setTimeout(() => controller.abort(), 10);
  const e = await pending;
  assert.equal((e as Error).name, 'AbortError');
});

test('the adapter receives the composed request as it is', async () => {
  const adapter = createMockAdapter([streamScript(GLASS_RAIN)]);
  await runVariation({ adapter, request, signal: signal() });
  assert.equal(adapter.requests[0], request);
});

test('runaway: more than 64 whitespace characters outside a string abort the call, whatever the chunking', async () => {
  const spaces = ' '.repeat(65);
  for (const size of [1, 7, 65]) {
    const adapter = createMockAdapter([[...streamScript('{"engine":' + spaces + 'x', { size }).slice(0, -1), { wait: 5000 }, { done: 'end' }]]);
    const started = Date.now();
    const r = await runVariation({ adapter, request, signal: signal() });
    assert.equal(r.ok, false);
    assert.equal((r as { failure: string }).failure, 'runaway');
    assert.ok(Date.now() - started < 1000, 'the call is aborted, not waited out');
  }
  // 64 is fine, and whitespace inside a string does not count
  const ok = JSON.parse(GLASS_RAIN);
  ok.explanation = ' '.repeat(200) + 'quiet';
  assert.ok((await runVariation({ adapter: createMockAdapter([streamScript(JSON.stringify(ok).replace('"engine":', '"engine":' + ' '.repeat(64)))]), request, signal: signal() })).ok);
});

test('timeouts: no first token in time, and the total time, each fail as `timeout`', async () => {
  const limits = { firstTokenMs: 40, totalMs: 120 };
  const slowStart = createMockAdapter([[{ wait: 5000 }, { text: '{' }, { done: 'end' }]]);
  const a = await runVariation({ adapter: slowStart, request, signal: signal(), limits });
  assert.equal((a as { failure: string }).failure, 'timeout');
  const slowTotal = createMockAdapter([[{ text: '{' }, { wait: 60 }, { text: '"engine":' }, { wait: 60 }, { text: '{' }, { wait: 60 }, { done: 'end' }]]);
  const b = await runVariation({ adapter: slowTotal, request, signal: signal(), limits });
  assert.equal((b as { failure: string }).failure, 'timeout');
  // a user abort still wins over the limits
  const c = new AbortController();
  const run = runVariation({ adapter: createMockAdapter([[{ wait: 5000 }]]), request, signal: c.signal, limits: { firstTokenMs: 1000, totalMs: 2000 } });
  setTimeout(() => c.abort(), 10);
  await assert.rejects(run, { name: 'AbortError' });
});

test('activity that is not text (thinking) satisfies the first-token time limit, not the total one', async () => {
  const limits = { firstTokenMs: 40, totalMs: 400 };
  const thinking = createMockAdapter([[{ activity: true }, { wait: 90 }, ...streamScript(GLASS_RAIN, { size: 100000 })]]);
  assert.equal((await runVariation({ adapter: thinking, request, signal: signal(), limits })).ok, true);
  const forever = createMockAdapter([[{ activity: true }, { wait: 5000 }]]);
  const result = await runVariation({ adapter: forever, request, signal: signal(), limits: { firstTokenMs: 40, totalMs: 80 } });
  assert.equal((result as { failure: string }).failure, 'timeout');
});

test('the request can ask for unconstrained output and the schema then rides in the prompt', async () => {
  const constrained = composeRequest({ shape: 'arrays', model: 'm', prompt: 'p', direction: DIRECTIONS[0]! });
  const free = composeRequest({ shape: 'arrays', model: 'm', prompt: 'p', direction: DIRECTIONS[0]!, unconstrained: true });
  assert.equal(constrained.unconstrained, false);
  assert.equal(free.unconstrained, true);
  assert.ok(!constrained.system.includes('JSON Schema'));
  assert.ok(free.system.startsWith(constrained.system));
  assert.ok(free.system.includes('"additionalProperties"'));
});

test('an answer wrapped in a Markdown code fence is read (no response format could be asked for)', async () => {
  for (const wrapped of ['```json\n' + GLASS_RAIN + '\n```', '\n```\n' + GLASS_RAIN + '\n```\n']) {
    const result = await runVariation({ adapter: createMockAdapter([streamScript(wrapped, { size: 9 })]), request, signal: signal() });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.patch.name, 'Glass Rain');
  }
});

test('an image request: the answer must start with imageReading, which comes back with the Patch', async () => {
  const image = { mediaType: 'image/jpeg' as const, data: 'AAAA' };
  const imageRequest = composeRequest({ shape: 'arrays', model: DEFAULT_MODEL.openai, prompt: '', direction: DIRECTIONS[0]!, image, uiLanguage: 'English' });
  const answer = JSON.stringify({ imageReading: 'Rain on a window at night.', ...JSON.parse(GLASS_RAIN) });
  const progress: Progress[] = [];
  const result = await runVariation({ adapter: createMockAdapter([streamScript(answer, { size: 4 })]), request: imageRequest, signal: signal(), onProgress: (p) => progress.push(p) });
  assert.ok(result.ok);
  assert.equal(result.imageReading, 'Rain on a window at night.');
  assert.equal(progress.at(-1)!.engineValues, 83);
  // an answer without it is invalid for an image request
  const bad = await runVariation({ adapter: createMockAdapter([streamScript(GLASS_RAIN)]), request: imageRequest, signal: signal() });
  assert.equal(bad.ok, false);
  // and a text-only request has no reading
  const plain = await runVariation({ adapter: createMockAdapter([streamScript(GLASS_RAIN)]), request, signal: signal() });
  assert.ok(plain.ok);
  assert.equal(plain.imageReading, undefined);
});
