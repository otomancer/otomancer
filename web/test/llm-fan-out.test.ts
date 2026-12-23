// The fan-out of a Generation and its record, shared by the app (`state/generation.ts`) and the evaluation harness.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { CONTRACT_VERSION, DIRECTIONS, IMAGE_CONTRACT_VERSION } from '../src/llm/compose.ts';
import { fanOut } from '../src/llm/fanOut.ts';
import type { FanOutInput } from '../src/llm/fanOut.ts';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { generationRecord, variationRecord } from '../src/llm/record.ts';
import type { CallResult } from '../src/llm/call.ts';
import { loadInit } from '../src/factory/factory.ts';
import { GLASS_RAIN } from './support/glassRain.ts';

const usage = { inputTokens: 3, cachedInputTokens: 2, outputTokens: 1 };

async function settled(input: Partial<FanOutInput> = {}, indices = [0, 1, 2, 3]) {
  const adapter = createMockAdapter([streamScript(GLASS_RAIN, { usage })]);
  const results: [number, CallResult | null][] = [];
  await fanOut({ adapter, model: 'm', text: 'glassy rain', signal: new AbortController().signal, ...input }, indices, async (i, r) => void results.push([i, r]));
  return { adapter, results };
}

test('one call per index, each in its own direction, each settled with its result', async () => {
  const { adapter, results } = await settled();
  assert.deepEqual(adapter.requests.map((r) => DIRECTIONS.findIndex((d) => r.user.includes(d.text))), [0, 1, 2, 3]);
  assert.ok(adapter.requests.every((r) => r.user.includes('glassy rain') && r.effort === 'low' && !r.unconstrained));
  assert.deepEqual(results.map(([i, r]) => [i, r?.ok]).sort(), [[0, true], [1, true], [2, true], [3, true]]);
});

test('the effort and the unconstrained mode asked for reach every request', async () => {
  const { adapter } = await settled({ effort: 'high', unconstrained: true }, [2]);
  assert.equal(adapter.requests.length, 1);
  assert.equal(adapter.requests[0]!.effort, 'high');
  assert.equal(adapter.requests[0]!.unconstrained, true);
});

test('a model the adapter cannot constrain starts unconstrained', async () => {
  const mock = createMockAdapter([streamScript(GLASS_RAIN)]);
  const adapter = { ...mock, capabilities: { ...mock.capabilities, constrainedOutput: () => false } };
  await settled({ adapter }, [0]);
  assert.equal(mock.requests[0]!.unconstrained, true);
});

test('a cancelled call settles with null', async () => {
  const { results } = await settled({ signal: AbortSignal.abort() }, [0, 1]);
  assert.deepEqual(results, [[0, null], [1, null]]);
});

test('the record of a Variation, ok or failed', async () => {
  const [, ok] = (await settled({}, [1])).results[0]!;
  assert.ok(ok?.ok);
  const made = variationRecord(1, ok, 'entry-1', 0.5);
  assert.equal(made.direction, 'timbre');
  assert.deepEqual(made.outcome, { kind: 'ok', entryId: 'entry-1' });
  assert.deepEqual([made.explanation, made.usage, made.costEstimate, made.retries, 'unconstrained' in made], [ok.explanation, usage, 0.5, 0, false]);
  const failed = variationRecord(0, { ok: false, failure: 'timeout', usage, latencyMs: 7, retries: 1, unconstrained: true }, null);
  assert.deepEqual(failed, { direction: 'faithful', outcome: { kind: 'failed', failure: 'timeout' }, validationReport: [], usage, latencyMs: 7, retries: 1, costEstimate: null, unconstrained: true });
});

test('the Generation record: kind, source and versions; cards that never settled are left out', () => {
  const base = { id: 'g', createdAt: 5, text: 'x', provider: 'openai', model: 'm', effort: 'low', variations: [undefined] };
  assert.deepEqual(generationRecord({ ...base, source: null }), { id: 'g', createdAt: 5, kind: 'new', text: 'x', provider: 'openai', model: 'm', effort: 'low', schemaVersion: definition.schemaVersion, contractVersion: CONTRACT_VERSION, variations: [] });
  const source = { entryId: 'e', name: 'n', patch: loadInit().patch, provenance: { links: { generation: 'g0' } } };
  const refined = generationRecord({ ...base, source });
  assert.equal(refined.kind, 'refinement');
  assert.deepEqual(refined.source, { entryId: 'e', generationId: 'g0' });
  assert.equal('source' in generationRecord({ ...base, source: { ...source, entryId: null, provenance: {} } }), false);
});

test('the level correction is applied to every Variation that succeeded, and its entry joins the validation report', async () => {
  const seen: string[] = [];
  const levelling: FanOutInput['levelling'] = async (patch) => {
    seen.push(patch.name);
    const next = structuredClone(patch);
    next.engine.voice.level = 3;
    return { patch: next, correction: { kind: 'levelled', path: 'engine.voice.level', from: -30, to: -18, level: { from: -14, to: 3 } } };
  };
  const { results } = await settled({ levelling }, [0, 1]);
  assert.equal(seen.length, 2);
  for (const [, r] of results) {
    assert.ok(r?.ok);
    assert.equal(r.patch.engine.voice.level, 3);
    assert.equal(r.report.at(-1)?.kind, 'levelled');
  }
});

test('a failed Variation is not levelled, and a correction of null changes nothing', async () => {
  let calls = 0;
  const same: FanOutInput['levelling'] = async (patch) => (calls++, { patch, correction: null });
  const { results } = await settled({ levelling: same }, [0]);
  assert.equal(calls, 1);
  assert.equal(results[0]![1]!.ok && results[0]![1]!.report.some((c) => c.kind === 'levelled'), false);

  calls = 0;
  const failing = createMockAdapter([[{ error: 'auth' }]]);
  const failed: [number, CallResult | null][] = [];
  await fanOut({ adapter: failing, model: 'm', text: 'x', signal: new AbortController().signal, levelling: same }, [0], async (i, r) => void failed.push([i, r]));
  assert.equal(calls, 0);
  assert.equal(failed[0]![1]!.ok, false);
});

const IMAGE = { mediaType: 'image/jpeg' as const, data: 'QUJD' };

test('an image reaches every request, with the UI language, and every result carries its reading', async () => {
  const adapter = createMockAdapter([streamScript(JSON.stringify({ imageReading: 'Rain.', ...JSON.parse(GLASS_RAIN) }), { usage })]);
  const results: [number, CallResult | null][] = [];
  await fanOut({ adapter, model: 'm', text: '', image: IMAGE, uiLanguage: 'Italian', signal: new AbortController().signal }, [0, 1], async (i, r) => void results.push([i, r]));
  assert.ok(adapter.requests.every((r) => r.image === IMAGE && /in Italian/.test(r.user) && r.cacheKey.endsWith('-image')));
  assert.deepEqual(results.map(([, r]) => r?.ok && r.imageReading), ['Rain.', 'Rain.']);
});

test('an image is never dropped silently: an adapter that takes none refuses before any request', async () => {
  const mock = createMockAdapter([streamScript(GLASS_RAIN)]);
  const adapter = { ...mock, capabilities: { ...mock.capabilities, images: false } };
  await assert.rejects(() => fanOut({ adapter, model: 'm', text: 'p', image: IMAGE, signal: new AbortController().signal }, [0], () => {}), /does not take images/);
  assert.equal(mock.requests.length, 0);
});

test('the record has imageContractVersion only for an image Generation, and an empty text is valid', () => {
  const base = { id: 'g', createdAt: 1, source: null, provider: 'openai', model: 'm', effort: 'low', variations: [] };
  assert.equal(generationRecord({ ...base, text: 'p' }).imageContractVersion, undefined);
  assert.equal(Object.hasOwn(generationRecord({ ...base, text: 'p' }), 'imageContractVersion'), false);
  const r = generationRecord({ ...base, text: '', imageContractVersion: IMAGE_CONTRACT_VERSION });
  assert.equal(r.imageContractVersion, IMAGE_CONTRACT_VERSION);
  assert.equal(r.text, '');
});
