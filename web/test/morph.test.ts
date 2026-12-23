import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, encodePatchJson } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { loadInit } from '../src/factory/factory.ts';
import { createMorph } from '../src/state/morph.ts';
import type { MorphDeps, MorphSource } from '../src/state/morph.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import type { CaptureResult } from '../src/engine/protocol.ts';
import type { NewEntry } from '../src/library/library.ts';

const init = (): PatchJson => structuredClone(loadInit().patch);
const named = (name: string, change: (p: PatchJson) => void = () => {}): PatchJson => {
  const p = init();
  p.name = name;
  change(p);
  return p;
};

function setup(captureResult?: (calls: unknown[][]) => CaptureResult) {
  const calls: unknown[][] = [];
  const added: NewEntry[] = [];
  const hostLike = {
    snapshot: { status: 'ready' },
    subscribe: (_l: unknown) => () => {},
    setParam: () => {},
    setMacro: (i: number, v: number) => void calls.push(['setMacro', i, v]),
    setTempoOverride: () => {},
    setLatch: () => {},
    loadPatch: (slot: number, blob: ArrayBuffer) => void calls.push(['loadPatch', slot, blob.byteLength]),
    morphEngage: () => void calls.push(['morphEngage']),
    morphPosition: (v: number) => void calls.push(['morphPosition', v]),
    morphLeave: () => void calls.push(['morphLeave']),
    capture: async () => {
      calls.push(['capture']);
      return captureResult!(calls);
    },
  };
  const store = createPatchStore({ host: hostLike, definition, initial: named('Warm pad') });
  const deps: MorphDeps = {
    host: hostLike as unknown as MorphDeps['host'],
    store,
    definition,
    addCapture: async (entry) => {
      added.push(entry);
      return { id: 'cap-1', origin: 'capture', createdAt: 1, name: entry.name ?? entry.patch.name, favourite: false, factory: false, provenance: entry.provenance, macroNames: [], patch: entry.patch as never };
    },
  };
  const morph = createMorph(deps);
  return { calls, added, store, morph };
}

const source = (id: string | null, patch: PatchJson, prompt?: string): MorphSource => ({ id, name: patch.name, patch, provenance: prompt ? { prompt } : {} });
const blended = (): CaptureResult => {
  const p = named('ignored', (x) => {
    x.engine.filter.cutoff = 900;
    x.macros[0] = { name: 'ignored', value: 0.3, targets: [{ param: 'fx.reverb.mix', amount: 40 }] };
  });
  return { patch: encodePatchJson(definition, p), side: 1, dropped: [2, 0, 0, 0] };
};

test('engaging locks the editor, takes the current Patch as A and asks for nothing from the engine until B is chosen', () => {
  const { morph, store, calls } = setup();
  morph.engage(source('a-id', store.state.patch));
  assert.equal(morph.state.engaged, true);
  assert.equal(morph.state.a?.name, 'Warm pad');
  assert.equal(morph.state.b, null);
  assert.equal(store.state.morphLocked, true);
  assert.deepEqual(calls, []);
  morph.setPosition(0.5);
  assert.deepEqual(calls, [], 'no B, nothing to move');
});

test('choosing B loads slot B, engages the core, and builds the summary; a later B swaps without re-engaging', () => {
  const { morph, store, calls } = setup();
  morph.engage(source('a-id', store.state.patch));
  morph.setB(source('b-id', named('Bell', (p) => (p.engine.oscA.table = 'bell'))));
  assert.deepEqual(calls, [['loadPatch', 1, 940], ['morphEngage'], ['morphPosition', 0]]);
  assert.equal(morph.state.b?.name, 'Bell');
  assert.deepEqual(morph.state.summary?.switching, ['oscA.table']);
  calls.length = 0;
  morph.setB(source('c-id', named('Other')));
  assert.deepEqual(calls, [['loadPatch', 1, 940]]);
});

test('the position is clamped, remembered and sent', () => {
  const { morph, store, calls } = setup();
  morph.engage(source(null, store.state.patch));
  morph.setB(source('b', named('Bell')));
  calls.length = 0;
  morph.setPosition(0.4);
  morph.setPosition(7);
  morph.setPosition(Number.NaN);
  assert.equal(morph.state.position, 1);
  assert.deepEqual(calls, [['morphPosition', 0.4], ['morphPosition', 1]]);
});

test('Leave at position 0 changes nothing and creates no undo step', async () => {
  const { morph, store, calls } = setup();
  morph.engage(source(null, store.state.patch));
  morph.setB(source('b', named('Bell')));
  calls.length = 0;
  await morph.leave();
  assert.deepEqual(calls, [['morphLeave']]);
  assert.equal(morph.state.engaged, false);
  assert.equal(store.state.morphLocked, false);
  assert.equal(store.state.canUndo, false);
  assert.equal(store.state.patch.name, 'Warm pad');
});

test('Leave keeps what is heard, as one undo step; undoing it restores A and does not re-engage', async () => {
  const { morph, store, calls } = setup(() => blended());
  morph.engage(source(null, store.state.patch));
  morph.setB(source('b', named('Bell')));
  morph.setPosition(0.7);
  calls.length = 0;
  await morph.leave();
  assert.deepEqual(calls.map((c) => c[0]), ['capture', 'morphLeave', 'loadPatch']);
  assert.equal(store.state.patch.name, 'Warm pad × Bell');
  assert.equal(store.state.patch.engine.filter.cutoff, 900);
  assert.equal(store.state.patch.macros[0].name, '', 'B dominated and has unnamed Macros');
  assert.equal(store.state.edited, true);
  assert.equal(morph.state.engaged, false);
  calls.length = 0;
  store.undo();
  assert.equal(store.state.patch.name, 'Warm pad');
  assert.equal(morph.state.engaged, false);
  assert.deepEqual(calls.map((c) => c[0]), ['loadPatch']);
});

test('Capture stores a capture entry with both parents, the position and links, loads it as one undo step and leaves Morph', async () => {
  const { morph, store, added, calls } = setup(() => blended());
  morph.engage(source('a-id', store.state.patch, 'a warm pad'));
  morph.setB(source('b-id', named('Bell', (p) => { p.macros[0].name = 'Shine'; }), 'a bell'));
  morph.setPosition(0.7);
  calls.length = 0;
  const result = await morph.capture();
  assert.ok(result);
  assert.equal(added.length, 1);
  const entry = added[0]!;
  assert.equal(entry.origin, 'capture');
  assert.equal(entry.name, 'Warm pad × Bell');
  assert.deepEqual(entry.provenance.capture, { position: 0.7, parents: [{ name: 'Warm pad', prompt: 'a warm pad' }, { name: 'Bell', prompt: 'a bell' }] });
  assert.deepEqual(entry.provenance.links?.parents, ['a-id', 'b-id']);
  assert.equal(entry.patch.macros[0].name, 'Shine', 'the dominant side (B) names the Macros');
  assert.equal(entry.patch.macros[0].value, 0.3);
  assert.deepEqual(result.dropped, [2, 0, 0, 0]);
  assert.equal(result.item.id, 'cap-1');
  assert.equal(morph.state.engaged, false);
  assert.equal(store.state.patch.name, 'Warm pad × Bell');
  assert.equal(store.state.edited, false, 'it is a stored entry');
  assert.equal(store.state.canUndo, true);
  assert.equal(calls.some((c) => c[0] === 'morphLeave'), true);
});

test('a Capture that fails validation is reported and changes nothing', async () => {
  const { morph, store } = setup(() => ({ patch: new ArrayBuffer(8), side: 0, dropped: [0, 0, 0, 0] }));
  morph.engage(source(null, store.state.patch));
  morph.setB(source('b', named('Bell')));
  morph.setPosition(0.5);
  const result = await morph.capture();
  assert.equal(result, null);
  assert.equal(morph.state.engaged, true);
  assert.ok(morph.state.error);
});

test('a Capture needs a B; with none it does nothing', async () => {
  const { morph, store, added } = setup(() => blended());
  morph.engage(source(null, store.state.patch));
  assert.equal(await morph.capture(), null);
  assert.equal(added.length, 0);
});

test('after an engine restart a Morph in progress is sent again: B, engage, and the position', () => {
  const { morph, store, calls } = setup();
  morph.engage(source(null, store.state.patch));
  morph.setB(source('b', named('Bell')));
  morph.setPosition(0.6);
  calls.length = 0;
  morph.resync();
  assert.deepEqual(calls, [['loadPatch', 1, 940], ['morphEngage'], ['morphPosition', 0.6]]);
});

test('Leave without a B just ends Morph', async () => {
  const { morph, store, calls } = setup();
  morph.engage(source(null, store.state.patch));
  await morph.leave();
  assert.equal(morph.state.engaged, false);
  assert.equal(store.state.morphLocked, false);
  assert.deepEqual(calls, []);
});

test('restore puts an engaged Morph back without sending anything to the engine, and locks the editor', () => {
  const { calls, store, morph } = setup();
  const a = source(null, named('A side'));
  const b = source(null, named('B side', (p) => (p.engine.filter.cutoff = 900)));
  morph.restore({ a, b, position: 0.4 });
  assert.equal(morph.state.engaged, true);
  assert.equal(morph.state.b?.name, 'B side');
  assert.equal(morph.state.position, 0.4);
  assert.notEqual(morph.state.summary, null);
  assert.equal(store.state.morphLocked, true);
  assert.deepEqual(calls, []);
  morph.restore(null);
  assert.equal(morph.state.engaged, false);
  assert.equal(store.state.morphLocked, false);
  assert.deepEqual(calls, []);
});

test('a restored Morph captures with both parents named', async () => {
  const { added, morph } = setup(blended);
  morph.restore({ a: source(null, named('A side')), b: source(null, named('B side')), position: 0.4 });
  await morph.capture();
  assert.equal(added[0]!.provenance.capture?.position, 0.4);
  assert.deepEqual(added[0]!.provenance.capture?.parents.map((p) => p.name), ['A side', 'B side']);
});

test('Capture keeps the Image reading of each parent', async () => {
  const { morph, store, added } = setup(() => blended());
  morph.engage({ ...source('a-id', store.state.patch, 'a warm pad'), provenance: { imageReading: 'Warm dusk.' } });
  morph.setB(source('b-id', named('Bell'), 'a bell'));
  morph.setPosition(0.5);
  await morph.capture();
  assert.deepEqual(added[0]!.provenance.capture?.parents.map((p) => p.imageReading), ['Warm dusk.', undefined]);
});
