import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { definition } from '@llm-synth/schema';
import { createGenerator } from '../src/state/generation.ts';
import type { GeneratorDeps, GeneratorState } from '../src/state/generation.ts';
import { createLibrary } from '../src/library/library.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { CONTRACT_VERSION } from '../src/llm/compose.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { GLASS_RAIN } from './support/glassRain.ts';
import type { GenerationRecord } from '../src/llm/record.ts';
import { openDb } from '../src/library/idb.ts';

async function setup(scripts: Parameters<typeof createMockAdapter>[0], overrides: Partial<GeneratorDeps> = {}) {
  const idb = new IDBFactory();
  let n = 0;
  const library = createLibrary({ indexedDB: idb, local: null, storageManager: null, openChannel: null, now: () => 5000 + n, uuid: () => `id-${++n}` }, loadFactory());
  await library.open();
  const sent: unknown[][] = [];
  const host = {
    setParam: () => {},
    setMacro: (i: number, v: number) => void sent.push(['setMacro', i, v]),
    loadPatch: (slot: number, blob: ArrayBuffer) => void sent.push(['loadPatch', slot, blob.byteLength]),
    setTempoOverride: () => {},
    setLatch: () => {},
  };
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  const adapter = createMockAdapter(scripts);
  const loaded: string[] = [];
  const generator = createGenerator({
    library,
    store,
    resolve: () => ({ adapter, provider: 'openai', model: DEFAULT_MODEL.openai }),
    onLoaded: (entry) => loaded.push(entry.id),
    now: () => 9000,
    uuid: () => `gen-${++n}`,
    ...overrides,
  });
  const states: GeneratorState[] = [];
  generator.subscribe((s) => states.push(s));
  const records = async () => {
    const db = await openDb(idb);
    return db.getAll<GenerationRecord>('generations');
  };
  return { library, store, generator, adapter, sent, loaded, states, records };
}

test('a Prompt becomes a variation entry with Provenance, a Generation record, and the current Patch, in one undo step', async () => {
  const { library, store, generator, loaded, records, adapter } = await setup([streamScript(GLASS_RAIN, { usage: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 900 } })]);
  assert.equal(store.state.canUndo, false);
  await generator.generate('glassy rain');

  const entry = library.state.items.find((i) => i.origin === 'variation')!;
  assert.ok(entry);
  assert.equal(entry.name, 'Glass Rain');
  assert.equal(entry.provenance.prompt, 'glassy rain');
  assert.match(entry.provenance.explanation!, /glassy tables/);
  assert.equal(entry.provenance.provider, 'openai');
  assert.equal(entry.provenance.model, DEFAULT_MODEL.openai);
  assert.equal(entry.provenance.links?.variation, 0);

  assert.equal(store.state.patch.name, 'Glass Rain');
  assert.equal(store.state.edited, false);
  assert.deepEqual(store.state.patch.macros.map((m) => m.value), [0, 0, 0, 0]);
  assert.deepEqual(loaded, [entry.id]);
  store.undo();
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.canUndo, false, 'applying a Generation is exactly one undo step');

  const [record] = await records();
  assert.ok(record);
  assert.equal(record.id, entry.provenance.links?.generation);
  assert.equal(record.kind, 'new');
  assert.equal(record.text, 'glassy rain');
  assert.equal(record.provider, 'openai');
  assert.equal(record.model, DEFAULT_MODEL.openai);
  assert.equal(record.effort, 'low');
  assert.equal(record.schemaVersion, definition.schemaVersion);
  assert.equal(record.contractVersion, CONTRACT_VERSION);
  assert.equal(record.variations.length, 1);
  const v = record.variations[0]!;
  assert.deepEqual(v.outcome, { kind: 'ok', entryId: entry.id });
  assert.equal(v.direction, 'faithful');
  assert.deepEqual(v.usage, { inputTokens: 100, cachedInputTokens: 60, outputTokens: 900 });
  assert.deepEqual(v.validationReport, []);
  assert.equal(v.retries, 0);
  assert.equal(v.costEstimate, null);
  assert.match(v.explanation!, /glassy tables/);
  assert.equal('patch' in v, false, 'the Patch lives in its Library entry, not in the record');
  assert.equal(adapter.requests.length, 1);
});

test('the thread turn carries progress while running, then the card, the Explanation and the report', async () => {
  const { generator, states } = await setup([streamScript(GLASS_RAIN, { size: 5 })]);
  await generator.generate('glassy rain');
  const first = states[0]!.turns.at(-1)!;
  assert.equal(first.status, 'running');
  assert.equal(first.text, 'glassy rain');
  assert.equal(first.kind, 'new');
  const counts = states.map((s) => s.turns.at(-1)!.variation.progress.engineValues);
  assert.ok(counts.some((c) => c > 0 && c < 83));
  assert.equal(counts.at(-1), 83);
  const done = states.at(-1)!.turns.at(-1)!;
  assert.equal(done.status, 'done');
  assert.deepEqual(done.variation.card, { name: 'Glass Rain', macroNames: ['Shimmer', 'Drizzle', 'Thaw', 'Hush'], oscATable: 'glass', patternMode: 'off', tempo: 120 });
  assert.match(done.variation.explanation, /glassy tables/);
  assert.deepEqual(done.variation.report, []);
  assert.equal(done.variation.failure, null);
});

test('a failed Variation changes nothing: no entry, the current Patch stays, and the record says why', async () => {
  const { library, store, generator, loaded, records, states } = await setup([[{ text: '{"engine":' }, { done: 'end' }]]);
  await generator.generate('x');
  assert.equal(library.state.items.some((i) => i.origin === 'variation'), false);
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.canUndo, false);
  assert.deepEqual(loaded, []);
  const turn = states.at(-1)!.turns.at(-1)!;
  assert.equal(turn.status, 'failed');
  assert.equal(turn.variation.failure, 'invalid_json');
  const [record] = await records();
  assert.deepEqual(record!.variations[0]!.outcome, { kind: 'failed', failure: 'invalid_json' });
});

test('Cancel aborts the call, records nothing and changes nothing', async () => {
  const { library, store, generator, records, states } = await setup([[{ text: '{' }, { wait: 5000 }, { done: 'end' }]]);
  const run = generator.generate('x');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(generator.state.running, true);
  generator.cancel();
  await run;
  assert.equal(generator.state.running, false);
  assert.equal(states.at(-1)!.turns.at(-1)!.status, 'cancelled');
  assert.equal(library.state.items.some((i) => i.origin === 'variation'), false);
  assert.equal(store.state.patch.name, 'Init');
  assert.deepEqual(await records(), []);
});

test('with no usable provider (no key), nothing is called and no turn is made', async () => {
  const { generator, adapter } = await setup([streamScript(GLASS_RAIN)], { resolve: () => null });
  await generator.generate('x');
  assert.equal(adapter.requests.length, 0);
  assert.equal(generator.state.turns.length, 0);
  assert.equal(generator.state.running, false);
});

test('a Generation while the store is locked for Morph keeps the entry in the Library but does not load it', async () => {
  const { library, store, generator, loaded, states } = await setup([streamScript(GLASS_RAIN)]);
  store.setMorphLocked(true);
  await generator.generate('x');
  assert.ok(library.state.items.some((i) => i.origin === 'variation'));
  assert.equal(store.state.patch.name, 'Init');
  assert.deepEqual(loaded, []);
  assert.equal(states.at(-1)!.turns.at(-1)!.variation.loaded, false);
});

test('a second Generation is refused while one runs', async () => {
  const { generator, adapter } = await setup([[{ wait: 30 }, ...streamScript(GLASS_RAIN)]]);
  const first = generator.generate('a');
  await generator.generate('b');
  await first;
  assert.equal(adapter.requests.length, 1);
});
