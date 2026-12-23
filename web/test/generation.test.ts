import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { coverOf } from '../src/state/cover.ts';
import { definition } from '@otomancer/schema';
import { createGenerator, parseRunningNote, runningNote } from '../src/state/generation.ts';
import type { GeneratorDeps, GeneratorState } from '../src/state/generation.ts';
import { createLibrary } from '../src/library/library.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { CONTRACT_VERSION, IMAGE_CONTRACT_VERSION } from '../src/llm/compose.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';
import { GLASS_RAIN } from './support/glassRain.ts';
import type { GenerationRecord } from '../src/llm/record.ts';
import type { RefineSource } from '../src/llm/refine.ts';
import type { MorphSource } from '../src/state/morph.ts';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import { openDb } from '../src/library/idb.ts';
import { createCompatibleAdapter } from '../src/llm/compatible.ts';

async function setup(scripts: Parameters<typeof createMockAdapter>[0], overrides: Partial<GeneratorDeps> = {}) {
  const idb = new IDBFactory();
  let n = 0;
  const library = createLibrary({ storage: () => indexedDbStorage(idb, null), local: null, storageManager: null, now: () => 5000 + n, uuid: () => `id-${++n}` }, loadFactory());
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
    sleep: async () => {},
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
  const { generator, states, store } = await setup([streamScript(GLASS_RAIN, { size: 5 })]);
  await generator.generate('glassy rain');
  const first = states[0]!.turns.at(-1)!;
  assert.equal(first.status, 'running');
  assert.equal(first.text, 'glassy rain');
  assert.equal(first.kind, 'new');
  const counts = states.map((s) => s.turns.at(-1)!.variations[0]!.progress.engineValues);
  assert.ok(counts.some((c) => c > 0 && c < 83));
  assert.equal(counts.at(-1), 83);
  const done = states.at(-1)!.turns.at(-1)!;
  assert.equal(done.status, 'done');
  const { cover, ...card } = done.variations[0]!.card!;
  assert.deepEqual(card, { name: 'Glass Rain', macroNames: ['Shimmer', 'Drizzle', 'Thaw', 'Hush'], oscATable: 'glass', patternMode: 'off', tempo: 120 });
  assert.deepEqual(cover, coverOf(store.state.patch)); // the cover of the Patch that was made
  assert.match(done.variations[0]!.explanation, /glassy tables/);
  assert.deepEqual(done.variations[0]!.report, []);
  assert.equal(done.variations[0]!.failure, null);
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
  assert.equal(turn.variations[0]!.failure, 'invalid_json');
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
  assert.equal(states.at(-1)!.turns.at(-1)!.variations[0]!.loaded, false);
});

test('a second Generation is refused while one runs', async () => {
  const { generator, adapter } = await setup([[{ wait: 30 }, ...streamScript(GLASS_RAIN)]]);
  const first = generator.generate('a');
  await generator.generate('b');
  await first;
  assert.equal(adapter.requests.length, 1);
});

const variant = (name: string) => GLASS_RAIN.replace('"Glass Rain"', JSON.stringify(name));

test('n Variations run in parallel with distinct directions: faithful first, then the fixed axes, sharing one prefix', async () => {
  const { generator, adapter, library, records } = await setup([streamScript(GLASS_RAIN)]);
  await generator.generate('glassy rain', 3);
  assert.equal(adapter.requests.length, 3);
  const users = adapter.requests.map((r) => r.user);
  assert.match(users[0]!, /most literal/);
  assert.equal(new Set(users).size, 3);
  assert.ok(users.every((u) => u.startsWith('Prompt: glassy rain\nDirection: ')));
  assert.equal(new Set(adapter.requests.map((r) => r.system + r.cacheKey + JSON.stringify(r.examples))).size, 1);
  assert.equal(library.state.items.filter((i) => i.origin === 'variation').length, 3, 'every ok Variation becomes a Library entry');
  const [record] = await records();
  assert.deepEqual(record!.variations.map((v) => v.direction), ['faithful', 'timbre', 'movement']);
  assert.deepEqual(generator.state.turns[0]!.variations.map((v) => v.direction), ['faithful', 'timbre', 'movement']);
  // the count is clamped to 1-4
  await generator.generate('again', 9);
  assert.equal(generator.state.turns[1]!.variations.length, 4);
  await generator.generate('again', 0);
  assert.equal(generator.state.turns[2]!.variations.length, 1);
});

test('cards keep direction order whatever the arrival; the first to complete loads and the rest do not take over', async () => {
  const { generator, store, loaded, library } = await setup([
    [{ wait: 60 }, ...streamScript(variant('First dir')) ],
    streamScript(variant('Second dir')),
    [{ wait: 30 }, ...streamScript(variant('Third dir'))],
  ]);
  await generator.generate('x', 3);
  const turn = generator.state.turns[0]!;
  assert.deepEqual(turn.variations.map((v) => v.card!.name), ['First dir', 'Second dir', 'Third dir']);
  assert.equal(store.state.patch.name, 'Second dir', 'the first to complete is loaded');
  assert.equal(turn.selected, 1);
  assert.deepEqual(turn.variations.map((v) => v.loaded), [false, true, false]);
  assert.equal(loaded.length, 1);
  assert.equal(library.state.items.filter((i) => i.origin === 'variation').length, 3);
});

test('clicking a card auditions it: it becomes current, with no extra undo step; one undo undoes the whole Generation', async () => {
  const { generator, store, loaded, library } = await setup([streamScript(variant('One')), streamScript(variant('Two'))]);
  await generator.generate('x', 2);
  const id = generator.state.turns[0]!.id;
  assert.equal(store.state.patch.name, 'One');
  generator.select(id, 1);
  assert.equal(store.state.patch.name, 'Two');
  assert.equal(generator.state.turns[0]!.selected, 1);
  assert.equal(loaded.length, 2);
  assert.equal(loaded[1], library.state.items.find((i) => i.name === 'Two')!.id);
  generator.select(id, 0);
  assert.equal(store.state.patch.name, 'One');
  store.undo();
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.canUndo, false);
});

test('an arrival after the user picked another card does not take over', async () => {
  const { generator, store } = await setup([streamScript(variant('Fast')), [{ wait: 80 }, ...streamScript(variant('Slow'))]]);
  const run = generator.generate('x', 2);
  await new Promise((r) => setTimeout(r, 30));
  const id = generator.state.turns[0]!.id;
  assert.equal(store.state.patch.name, 'Fast');
  generator.select(id, 0);
  await run;
  assert.equal(store.state.patch.name, 'Fast');
  assert.equal(generator.state.turns[0]!.variations[1]!.status, 'ok');
});

test('select is refused for a failed card and while Morph is engaged', async () => {
  const { generator, store } = await setup([streamScript(variant('Good')), [{ error: 'auth' }]]);
  await generator.generate('x', 2);
  const id = generator.state.turns[0]!.id;
  generator.select(id, 1);
  assert.equal(store.state.patch.name, 'Good');
  store.setMorphLocked(true);
  generator.select(id, 0);
  assert.equal(generator.state.turns[0]!.selected, 0);
});

test('partial success still applies: the failed card shows its class, the others load, the record has both', async () => {
  const { generator, store, records, adapter } = await setup([streamScript(variant('Good')), [{ error: 'auth' }]]);
  await generator.generate('x', 2);
  const turn = generator.state.turns[0]!;
  assert.equal(turn.status, 'done');
  assert.equal(store.state.patch.name, 'Good');
  assert.equal(turn.variations[1]!.status, 'failed');
  assert.equal(turn.variations[1]!.failure, 'auth');
  assert.equal(adapter.requests.length, 2, 'auth is not retried');
  const [record] = await records();
  assert.deepEqual(record!.variations.map((v) => v.outcome.kind), ['ok', 'failed']);
  assert.equal(record!.variations[1]!.retries, 0);
});

test('every Variation failing changes nothing, marks the turn failed, and Retry runs them again and applies the success', async () => {
  const bad = [{ text: '{' }, { done: 'end' as const }];
  const { generator, store, adapter, records, library } = await setup([bad, bad, bad, bad, streamScript(variant('Back')), streamScript(variant('Again'))]);
  await generator.generate('x', 2);
  let turn = generator.state.turns[0]!;
  assert.equal(turn.status, 'failed');
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.canUndo, false);
  assert.equal(library.state.items.some((i) => i.origin === 'variation'), false);
  assert.deepEqual(turn.variations.map((v) => [v.failure, v.retries]), [['invalid_json', 1], ['invalid_json', 1]]);
  assert.equal(adapter.requests.length, 4, 'one automatic retry each');
  assert.equal((await records())[0]!.variations[0]!.retries, 1);

  await generator.retry(turn.id);
  turn = generator.state.turns[0]!;
  assert.equal(turn.status, 'done');
  assert.equal(store.state.patch.name, 'Back');
  assert.equal(store.state.canUndo, true);
  const record = (await records()).find((r) => r.id === turn.id)!;
  assert.deepEqual(record.variations.map((v) => v.outcome.kind), ['ok', 'ok']);
  assert.equal((await records()).length, 1, 'the record is updated, not duplicated');
});

test('Retry on one card leaves the others alone and does not take over a chosen card', async () => {
  const { generator, store, adapter } = await setup([streamScript(variant('Good')), [{ error: 'auth' }], streamScript(variant('Fixed'))]);
  await generator.generate('x', 2);
  const id = generator.state.turns[0]!.id;
  await generator.retry(id, 0); // not failed: nothing to do
  assert.equal(adapter.requests.length, 2);
  await generator.retry(id, 1);
  assert.equal(adapter.requests.length, 3);
  const turn = generator.state.turns[0]!;
  assert.deepEqual(turn.variations.map((v) => v.status), ['ok', 'ok']);
  assert.equal(store.state.patch.name, 'Good');
  assert.equal(turn.selected, 0);
});

test('a schema rejection is remembered for the model, reported on the card and in the record', async () => {
  const remembered: string[][] = [];
  const { generator, adapter, records } = await setup([[{ error: 'schema_rejected' }], streamScript(GLASS_RAIN)], { onSchemaRejected: (p, m) => void remembered.push([p, m]) });
  await generator.generate('x');
  assert.deepEqual(remembered, [['openai', DEFAULT_MODEL.openai]]);
  assert.deepEqual(adapter.requests.map((r) => r.unconstrained), [false, true]);
  const v = generator.state.turns[0]!.variations[0]!;
  assert.equal(v.status, 'ok');
  assert.equal(v.unconstrained, true);
  assert.equal(v.retries, 0);
  assert.equal((await records())[0]!.variations[0]!.unconstrained, true);
});

test('a saved endpoint: the record names the preset, the rejection is remembered for the endpoint, and the turn says it is local', async () => {
  const remembered: string[][] = [];
  const adapter = createMockAdapter([[{ error: 'schema_rejected' }], streamScript(GLASS_RAIN)]);
  const { generator, records } = await setup([], {
    resolve: () => ({ adapter, provider: 'ollama', model: 'qwen3', rememberAs: 'endpoint:1', local: true }),
    onSchemaRejected: (p, m) => void remembered.push([p, m]),
  });
  await generator.generate('x');
  assert.deepEqual(remembered, [['endpoint:1', 'qwen3']]);
  assert.equal(generator.state.turns[0]!.local, true);
  assert.equal((await records())[0]!.provider, 'ollama');
});

test('a model already known to reject the schema (or the debug flag) starts unconstrained', async () => {
  const idb = await setup([streamScript(GLASS_RAIN)], {});
  const adapter = idb.adapter;
  const flagged = await setup([streamScript(GLASS_RAIN)], { resolve: () => ({ adapter, provider: 'openai', model: 'm', unconstrained: true }) });
  await flagged.generator.generate('x');
  assert.deepEqual(adapter.requests.map((r) => r.unconstrained), [true]);
});

test('a model the adapter says has no constrained output starts unconstrained', async () => {
  const mock = createMockAdapter([streamScript(GLASS_RAIN)]);
  const asked: string[] = [];
  const adapter = { ...mock, capabilities: { ...mock.capabilities, constrainedOutput: (model: string) => (asked.push(model), false) } };
  const { generator } = await setup([], { resolve: () => ({ adapter, provider: 'openai', model: 'plain-model' }) });
  await generator.generate('glassy rain');
  assert.deepEqual(mock.requests.map((r) => r.unconstrained), [true]);
  assert.ok(asked.includes('plain-model'));
});

test('Cancel aborts every call; completed Variations stay, the rest are cancelled, and a Generation with nothing settled is not archived', async () => {
  const { generator, records, library } = await setup([streamScript(variant('Done')), [{ text: '{' }, { wait: 5000 }], [{ wait: 5000 }]]);
  const run = generator.generate('x', 3);
  await new Promise((r) => setTimeout(r, 50));
  generator.cancel();
  await run;
  const turn = generator.state.turns[0]!;
  assert.deepEqual(turn.variations.map((v) => v.status), ['ok', 'cancelled', 'cancelled']);
  assert.equal(turn.status, 'done');
  assert.equal(generator.state.running, false);
  assert.equal(library.state.items.filter((i) => i.origin === 'variation').length, 1);
  assert.deepEqual((await records())[0]!.variations.map((v) => v.outcome.kind), ['ok']);
});

test('one failure class per card: timeout and runaway are reported, retried once, and do not sink the others', async () => {
  const { generator, adapter } = await setup([
    streamScript(variant('Good')),
    [{ text: '{"a":' + ' '.repeat(70) }, { wait: 5000 }],
    [{ wait: 5000 }],
    [{ text: '{"a":' + ' '.repeat(70) }, { wait: 5000 }], // the runaway card's retry is the next call to start
    [{ wait: 5000 }],
  ], { limits: { firstTokenMs: 40, totalMs: 500 } });
  await generator.generate('x', 3);
  const v = generator.state.turns[0]!.variations;
  assert.deepEqual(v.map((c) => c.failure), [null, 'runaway', 'timeout']);
  assert.deepEqual(v.map((c) => c.retries), [0, 1, 1]);
  assert.equal(adapter.requests.length, 5);
});

test('a cancelled card can be retried, and a cancelled Retry does not leave its old failure in the archive', async () => {
  const bad = [{ error: 'auth' as const }];
  const { generator, records } = await setup([bad, [{ wait: 5000 }], streamScript(variant('Later'))]);
  await generator.generate('x');
  const id = generator.state.turns[0]!.id;
  const run = generator.retry(id, 0);
  await new Promise((r) => setTimeout(r, 20));
  generator.cancel();
  await run;
  assert.equal(generator.state.turns[0]!.variations[0]!.status, 'cancelled');
  assert.deepEqual((await records())[0]!.variations, [], 'the superseded failure is not archived');
  await generator.retry(id, 0);
  assert.equal(generator.state.turns[0]!.variations[0]!.status, 'ok');
});

// ---- Refinement and Generation during Morph (ticket 22) ----

const refined = (change: (llm: Record<string, any>) => void = () => {}, declared = { changesMacros: false, changesPattern: false }) => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const llm = JSON.parse(GLASS_RAIN) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  change(llm);
  return JSON.stringify({ ...declared, ...llm });
};

/** Generates "glassy rain" so there is a Library entry with a Prompt to refine, and returns its refine source. */
async function withGlassRain(second: Parameters<typeof createMockAdapter>[0], overrides: Partial<GeneratorDeps> = {}) {
  const ctx = await setup([streamScript(GLASS_RAIN), ...second], overrides);
  await ctx.generator.generate('glassy rain');
  const item = ctx.library.state.items.find((i) => i.origin === 'variation')!;
  const source = (extra: Partial<RefineSource> = {}): RefineSource => ({ entryId: item.id, name: item.name, patch: ctx.store.state.patch, provenance: item.provenance, ...extra });
  return { ...ctx, item, source };
}

test('a Refinement sends the Patch, the instruction and the text chain, and its Variation records the chain', async () => {
  const { library, store, generator, adapter, records, item, source } = await withGlassRain([streamScript(refined((llm) => (llm.engine.filter.cutoff = 600)))]);
  store.setMacroPosition(0, 0.6);
  await generator.refine(source(), 'darker');

  const request = adapter.requests[1]!;
  assert.match(request.user, /Instruction: darker/);
  assert.match(request.user, /Original Prompt: glassy rain/);
  assert.match(request.user, /Name: Glass Rain/);
  assert.equal(JSON.stringify(request.schema).includes('changesMacros'), true);

  const entries = library.state.items.filter((i) => i.origin === 'variation');
  assert.equal(entries.length, 2);
  const child = entries.find((e) => e.id !== item.id)!;
  assert.equal(child.provenance.prompt, 'glassy rain');
  assert.deepEqual(child.provenance.refinements, ['darker']);
  assert.equal(child.provenance.links?.source, item.id);
  assert.equal((child.patch as { engine: { filter: { cutoff: number } } }).engine.filter.cutoff, 600);

  assert.equal(store.state.patch.engine.filter.cutoff, 600);
  assert.equal(store.state.patch.macros[0]!.value, 0.6, 'the live Macro position is kept');
  const [first, second] = await records();
  const record = [first!, second!].find((r) => r.kind === 'refinement')!;
  assert.equal(record.text, 'darker');
  assert.deepEqual(record.source, { entryId: item.id, generationId: item.provenance.links?.generation });
  assert.equal(record.variations[0]!.changesMacros, false);
  assert.equal(record.variations[0]!.changesPattern, false);
});

test('refining a Refinement extends the chain', async () => {
  const { library, generator, source, item } = await withGlassRain([streamScript(refined()), streamScript(refined())]);
  await generator.refine(source(), 'darker');
  const child = library.state.items.find((i) => i.origin === 'variation' && i.id !== item.id)!;
  await generator.refine(source({ entryId: child.id, name: child.name, provenance: child.provenance }), 'slower');
  const grandchild = library.state.items.filter((i) => i.origin === 'variation').find((i) => i.provenance.refinements?.length === 2)!;
  assert.deepEqual(grandchild.provenance.refinements, ['darker', 'slower']);
  assert.equal(grandchild.provenance.prompt, 'glassy rain');
});

test('a second Refinement of an image-only sound keeps the Image reading and sends it again', async () => {
  const { library, generator, adapter, store } = await setup([streamScript(IMAGE_ANSWER), streamScript(refined()), streamScript(refined())]);
  await generator.generate('', 1, PICTURE);
  const first = library.state.items.find((i) => i.origin === 'variation')!;
  await generator.refine({ entryId: first.id, name: first.name, patch: store.state.patch, provenance: first.provenance }, 'darker');
  const child = library.state.items.find((i) => i.origin === 'variation' && i.provenance.refinements?.length === 1)!;
  assert.equal(child.provenance.imageReading, 'Rain on a window at night.');
  assert.equal(child.provenance.prompt, undefined);
  await generator.refine({ entryId: child.id, name: child.name, patch: store.state.patch, provenance: child.provenance }, 'slower');
  const grandchild = library.state.items.find((i) => i.origin === 'variation' && i.provenance.refinements?.length === 2)!;
  assert.equal(grandchild.provenance.imageReading, 'Rain on a window at night.');
  assert.deepEqual(grandchild.provenance.refinements, ['darker', 'slower']);
  assert.equal(grandchild.provenance.prompt, undefined);
  const last = adapter.requests[2]!;
  assert.match(last.user, /Image reading: Rain on a window at night\./);
  assert.match(last.user, /1\. darker/);
  assert.equal(last.image, undefined, 'no image is sent in a Refinement');
});

test('a Patch with no Prompt sends only the Patch and the name, and its result has only the instruction as chain', async () => {
  const { library, generator, adapter, source } = await withGlassRain([streamScript(refined())]);
  await generator.refine(source({ entryId: null, name: 'My edit', provenance: {} }), 'brighter');
  const request = adapter.requests[1]!;
  assert.doesNotMatch(request.user, /Original Prompt|Earlier instructions/);
  assert.match(request.user, /Name: My edit/);
  const child = library.state.items.filter((i) => i.origin === 'variation').find((i) => i.provenance.refinements)!;
  assert.equal(child.provenance.prompt, undefined);
  assert.deepEqual(child.provenance.refinements, ['brighter']);
  assert.equal(child.provenance.links?.source, undefined);
});

test('undeclared Macro changes are restored and noted in the card and the record; the card lists before -> after', async () => {
  const { generator, states, records, source } = await withGlassRain([streamScript(refined((llm) => { llm.engine.filter.cutoff = 900; llm.macros[0].name = 'Nope'; }))]);
  await generator.refine(source(), 'darker');
  const card = states.at(-1)!.turns.at(-1)!.variations[0]!;
  assert.equal(card.card!.macroNames[0], 'Shimmer');
  assert.deepEqual(card.report.map((c) => [c.kind, c.path]), [['restored', 'macros']]);
  assert.deepEqual(card.changes!.params.map((p) => p.id), ['filter.cutoff']);
  assert.equal(card.changes!.params[0]!.after, 900);
  assert.equal(card.changes!.macros, false);
  const record = (await records()).find((r) => r.kind === 'refinement')!;
  assert.deepEqual(record.variations[0]!.validationReport.map((c) => c.kind), ['restored']);
  assert.equal(states.at(-1)!.turns.at(-1)!.kind, 'refinement');
  assert.equal(states.at(-1)!.turns.at(-1)!.sourceName, 'Glass Rain');
});

function morphFake(b: MorphSource | null = null) {
  const calls: MorphSource[] = [];
  const morph = { on: true, engaged: () => morph.on, setB: (next: MorphSource) => void calls.push(next) };
  return { morph, calls, b };
}

test('while Morph is engaged a Generation replaces B: nothing is loaded, no undo step, the Library and the record still get it', async () => {
  const { morph, calls } = morphFake();
  const { library, store, generator, loaded, records } = await setup([streamScript(GLASS_RAIN)], { morph });
  store.setMorphLocked(true);
  await generator.generate('glassy rain', 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.name, 'Glass Rain');
  assert.equal(calls[0]!.patch.name, 'Glass Rain');
  assert.equal(calls[0]!.id, library.state.items.find((i) => i.origin === 'variation')!.id);
  assert.equal(calls[0]!.provenance.prompt, 'glassy rain');
  assert.equal(store.state.patch.name, 'Init');
  assert.deepEqual(loaded, []);
  assert.equal(store.state.canUndo, false);
  assert.equal((await records()).length, 1);
});

test('clicking a card during Morph makes it B; a Refinement during Morph refines B and its result becomes B', async () => {
  const { morph, calls } = morphFake();
  const { generator, states, store, adapter, library } = await setup([streamScript(GLASS_RAIN), streamScript(GLASS_RAIN), streamScript(refined((llm) => (llm.name = 'Darker Rain')))], { morph });
  store.setMorphLocked(true);
  await generator.generate('glassy rain', 2);
  const turnId = states.at(-1)!.turns[0]!.id;
  assert.equal(calls.length, 1, 'the first to complete is B');
  generator.select(turnId, 1);
  assert.equal(calls.length, 2);
  assert.equal(states.at(-1)!.turns[0]!.selected, 1);

  const b = calls[1]!;
  await generator.refine({ entryId: b.id, name: b.name, patch: b.patch, provenance: b.provenance }, 'darker');
  assert.equal(calls.length, 3);
  assert.equal(calls[2]!.name, 'Darker Rain');
  assert.deepEqual(calls[2]!.provenance.refinements, ['darker']);
  assert.match(adapter.requests.at(-1)!.user, /Original Prompt: glassy rain/);
  assert.equal(states.at(-1)!.turns.at(-1)!.target, 'b');
  assert.equal(store.state.canUndo, false);
  assert.equal(library.state.items.filter((i) => i.origin === 'variation').length, 3);
});

test('a Generation started for B does not load into A when Morph was left meanwhile', async () => {
  const { morph, calls } = morphFake();
  const { generator, store, library, loaded } = await setup([[{ wait: 5 }, ...streamScript(GLASS_RAIN)]], { morph });
  store.setMorphLocked(true);
  const run = generator.generate('x');
  morph.on = false;
  store.setMorphLocked(false);
  await run;
  assert.equal(calls.length, 0);
  assert.deepEqual(loaded, []);
  assert.equal(store.state.patch.name, 'Init');
  assert.ok(library.state.items.some((i) => i.origin === 'variation'), 'still kept in the Library');
});

test('a routing 503 may be a passing outage: that call falls back, and nothing is remembered about the model', async () => {
  const formats: boolean[] = [];
  const adapter = createCompatibleAdapter({ baseUrl: 'https://openrouter.ai/api/v1' }, 'openrouter', async (_url, init) => {
    formats.push('response_format' in JSON.parse(init.body));
    const body = JSON.stringify({ error: { code: 503, message: 'There is no available model provider that meets your routing requirements' } });
    return { status: 503, headers: { get: () => null }, body: null, text: async () => body };
  });
  const remembered: string[] = [];
  const { generator } = await setup([], { resolve: () => ({ adapter, provider: 'openrouter', model: 'a/b' }), onSchemaRejected: (_p, m) => void remembered.push(m) });
  await generator.generate('x');
  assert.ok(formats.includes(false), 'the call did fall back');
  assert.equal(generator.state.turns[0]!.variations[0]!.unconstrained, true);
  assert.deepEqual(remembered, []);
});

test('the level correction reaches the Library entry, the current Patch, the card and the record, for a Generation and a Refinement', async () => {
  const levelling: GeneratorDeps['levelling'] = async (patch) => {
    const next = structuredClone(patch);
    next.engine.voice.level = 2.5;
    return { patch: next, correction: { kind: 'levelled', path: 'engine.voice.level', from: -31, to: -18.2, level: { from: patch.engine.voice.level, to: 2.5 } } };
  };
  const { library, store, generator, records, states, source } = await withGlassRain([streamScript(refined((llm) => (llm.engine.filter.cutoff = 600)))], { levelling });
  await generator.refine(source(), 'darker');

  assert.equal(store.state.patch.engine.voice.level, 2.5);
  const entries = library.state.items.filter((i) => i.origin === 'variation');
  assert.equal(entries.length, 2);
  for (const e of entries) {
    const read = library.read(e.id);
    assert.ok(read.ok && read.patch.engine.voice.level === 2.5);
  }
  const turns = states.at(-1)!.turns;
  for (const t of turns) assert.equal(t.variations[0]!.report.at(-1)?.kind, 'levelled');
  const stored = await records();
  assert.equal(stored.length, 2);
  for (const g of stored) assert.equal(g.variations[0]!.validationReport?.at(-1)?.kind, 'levelled');
});

// Closing the Plugin's window during a Generation cancels it; the next window shows the turn as interrupted
// (docs/plugin-window.md, Generation). The instance hands back what the page said it was running.
test('the Generation in flight is noted as text, and a new window restores it as an interrupted turn that changes nothing', async () => {
  const { generator, states, library, store, records } = await setup([[{ wait: 50 }, ...streamScript(GLASS_RAIN)]]);
  const notes: (string | null)[] = [];
  generator.subscribe((s) => {
    const note = s.running ? runningNote(s.turns.at(-1)!) : null;
    if (notes.at(-1) !== note) notes.push(note);
  });
  await generator.generate('glassy rain', 2);
  assert.equal(notes.length, 2); // running, then none
  const during = parseRunningNote(notes[0]!)!;
  assert.deepEqual({ kind: during.kind, text: during.text, count: during.count, provider: during.provider }, { kind: 'new', text: 'glassy rain', count: 2, provider: 'openai' });
  assert.equal(notes[1], null);
  void states;

  const second = await setup([]);
  second.generator.restoreInterrupted(during);
  const turn = second.generator.state.turns[0]!;
  assert.equal(turn.text, 'glassy rain');
  assert.equal(turn.status, 'cancelled');
  assert.equal(turn.interrupted, true);
  assert.deepEqual(turn.variations.map((v) => v.status), ['cancelled', 'cancelled']);
  assert.equal(second.generator.state.running, false);
  assert.equal(second.store.state.patch.name, 'Init'); // nothing loaded
  assert.equal((await second.records()).length, 0); // nothing archived
  assert.equal(second.library.state.items.filter((i) => i.origin === 'variation').length, 0);
  await second.generator.retry(turn.id); // a cancelled card of a restored turn has nothing to run again: it does nothing
  assert.equal(second.adapter.requests.length, 0);
  void library; void store; void records;
});

// A Reference image stays in the page: the note the instance keeps (capped at 64 KB) says only that the turn had one.
test('the note of a Generation from an image says it had an image and never carries it; the interrupted turn keeps that fact', async () => {
  const BIG = { mediaType: 'image/jpeg' as const, data: 'QUJD'.repeat(40_000) };
  const { generator } = await setup([[{ wait: 50 }, ...streamScript(IMAGE_ANSWER)]]);
  const notes: string[] = [];
  generator.subscribe((s) => {
    if (s.running) notes.push(runningNote(s.turns.at(-1)!));
  });
  await generator.generate('glassy rain', 1, BIG, 'VEhVTUI=');
  const note = notes[0]!;
  assert.ok(note.length < 2000);
  assert.equal(note.includes(BIG.data.slice(0, 40)), false);
  assert.equal(note.includes('VEhVTUI='), false);
  const parsed = parseRunningNote(note)!;
  assert.equal(parsed.image, true);
  const second = await setup([]);
  second.generator.restoreInterrupted(parsed);
  const turn = second.generator.state.turns[0]!;
  assert.equal(turn.image, true);
  assert.equal(turn.thumbnail, null);
  assert.equal(turn.interrupted, true);
  const plain = await setup([[{ wait: 50 }, ...streamScript(GLASS_RAIN)]]);
  const plainNotes: string[] = [];
  plain.generator.subscribe((s) => {
    if (s.running) plainNotes.push(runningNote(s.turns.at(-1)!));
  });
  await plain.generator.generate('glassy rain');
  assert.equal(parseRunningNote(plainNotes[0]!)!.image, false);
  // a note from before this field existed is a turn without an image
  const old = JSON.parse(plainNotes[0]!);
  delete old.image;
  assert.equal(parseRunningNote(JSON.stringify(old))!.image, false);
});

test('a note that is not a Generation in flight is not restored', async () => {
  assert.equal(parseRunningNote('not json'), null);
  assert.equal(parseRunningNote('{"id":5}'), null);
  assert.equal(parseRunningNote(JSON.stringify({ id: 'g', kind: 'new', text: 'x', sourceName: null, target: 'a', provider: 'openai', model: 'm', local: false, count: 9 })), null);
});

const PICTURE = { mediaType: 'image/jpeg' as const, data: 'QUJDREVG' };
const IMAGE_ANSWER = JSON.stringify({ imageReading: 'Rain on a window at night.', ...JSON.parse(GLASS_RAIN) });

test('an image alone makes Variations: the card holds the Image reading, the record the imageContractVersion and an empty text', async () => {
  const { library, generator, records, adapter } = await setup([streamScript(IMAGE_ANSWER)], { uiLanguage: () => 'Italian' });
  await generator.generate('', 2, PICTURE);
  assert.equal(adapter.requests.length, 2);
  assert.ok(adapter.requests.every((r) => r.image === PICTURE && /in Italian/.test(r.user)));
  const turn = generator.state.turns[0]!;
  assert.equal(turn.status, 'done');
  assert.equal(turn.text, '');
  assert.equal(turn.image, true);
  assert.deepEqual(turn.variations.map((v) => v.imageReading), ['Rain on a window at night.', 'Rain on a window at night.']);
  const [record] = await records();
  assert.equal(record!.text, '');
  assert.equal(record!.imageContractVersion, IMAGE_CONTRACT_VERSION);
  const entry = library.state.items.find((i) => i.origin === 'variation')!;
  assert.equal(entry.provenance.prompt, undefined);
  assert.equal(JSON.stringify(record).includes(PICTURE.data), false);
});

test('a Prompt with an image sends both; a text-only Generation has no image and no imageContractVersion', async () => {
  const both = await setup([streamScript(IMAGE_ANSWER)]);
  await both.generator.generate('glassy rain', 1, PICTURE);
  assert.ok(both.adapter.requests[0]!.user.startsWith('Prompt: glassy rain'));
  assert.equal(both.library.state.items.find((i) => i.origin === 'variation')!.provenance.prompt, 'glassy rain');
  const plain = await setup([streamScript(GLASS_RAIN)]);
  await plain.generator.generate('glassy rain');
  assert.equal(plain.adapter.requests[0]!.image, undefined);
  assert.equal(plain.generator.state.turns[0]!.image, false);
  assert.equal(plain.generator.state.turns[0]!.variations[0]!.imageReading, null);
  const [record] = await plain.records();
  assert.equal(Object.hasOwn(record!, 'imageContractVersion'), false);
});

test('nothing starts without a Prompt and without an image', async () => {
  const { generator, adapter } = await setup([streamScript(GLASS_RAIN)]);
  await generator.generate('  ', 1);
  assert.equal(adapter.requests.length, 0);
});

test('Retry sends the same image again', async () => {
  const { generator, adapter } = await setup([[{ error: 'auth' }], streamScript(IMAGE_ANSWER)]);
  await generator.generate('', 1, PICTURE);
  assert.equal(generator.state.turns[0]!.variations[0]!.status, 'failed');
  await generator.retry(generator.state.turns[0]!.id, 0);
  assert.equal(generator.state.turns[0]!.variations[0]!.status, 'ok');
  assert.equal(adapter.requests.length, 2);
  assert.deepEqual(adapter.requests.map((r) => r.image?.data), [PICTURE.data, PICTURE.data]);
});

test('a provider that takes no image does not start the Generation', async () => {
  const mock = createMockAdapter([streamScript(GLASS_RAIN)]);
  const adapter = { ...mock, capabilities: { ...mock.capabilities, images: false } };
  const { generator } = await setup([], { resolve: () => ({ adapter, provider: 'anthropic', model: 'm' }) });
  await generator.generate('p', 1, PICTURE);
  assert.equal(mock.requests.length, 0);
  assert.equal(generator.state.turns.length, 0);
});

test('an image Generation keeps the Image reading in every entry\'s Provenance and one thumbnail in the record', async () => {
  const { library, generator, records } = await setup([streamScript(IMAGE_ANSWER)]);
  await generator.generate('', 2, PICTURE, 'VEhVTUI=');
  const entries = library.state.items.filter((i) => i.origin === 'variation');
  assert.equal(entries.length, 2);
  assert.ok(entries.every((e) => e.provenance.imageReading === 'Rain on a window at night.'));
  const [record] = await records();
  assert.equal(record!.thumbnail, 'VEhVTUI=');
  assert.equal(JSON.stringify(record).split('VEhVTUI=').length - 1, 1, 'once, not per Variation');
  assert.equal(generator.state.turns[0]!.thumbnail, 'VEhVTUI=');
  assert.equal(JSON.stringify(record).includes(PICTURE.data), false);
});

test('a text-only Generation has no thumbnail', async () => {
  const { generator, records } = await setup([streamScript(GLASS_RAIN)]);
  await generator.generate('glassy rain');
  const [record] = await records();
  assert.equal(Object.hasOwn(record!, 'thumbnail'), false);
  assert.equal(generator.state.turns[0]!.thumbnail, null);
});
