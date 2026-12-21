import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { loadInit } from '../src/factory/factory.ts';
import { createMorph } from '../src/state/morph.ts';
import { createPatchStore } from '../src/state/patchStore.ts';
import { bindOutsideChanges } from '../src/state/outsideChanges.ts';
import type { OutsideChange } from '../src/engine/engineHost.ts';
import { paramValue } from '../src/state/params.ts';

const init = (): PatchJson => structuredClone(loadInit().patch);

/** A fake EngineHost: records what the app sends to it and lets a test report changes made outside the app. */
function setup() {
  const sent: unknown[][] = [];
  const listeners = new Set<(c: OutsideChange) => void>();
  const host = {
    snapshot: { status: 'ready' },
    subscribe: () => () => {},
    onOutsideChange(l: (c: OutsideChange) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    setParam: () => {},
    setMacro: (i: number, v: number) => void sent.push(['setMacro', i, v]),
    setTempoOverride: () => {},
    setLatch: () => {},
    loadPatch: (slot: number) => void sent.push(['loadPatch', slot]),
    morphEngage: () => void sent.push(['morphEngage']),
    morphPosition: (v: number) => void sent.push(['morphPosition', v]),
    morphLeave: () => {},
    capture: async () => {
      throw new Error('unused');
    },
  };
  const store = createPatchStore({ host, definition, initial: init() });
  const morph = createMorph({ host, store, definition, addCapture: async () => { throw new Error('unused'); } });
  const unbind = bindOutsideChanges(host, { store, morph, definition });
  const emit = (c: OutsideChange) => { for (const l of [...listeners]) l(c); };
  return { sent, store, morph, emit, unbind, listeners };
}

test('an outside Patch load becomes the current Patch as one undo step, and is not echoed to the host', () => {
  const { sent, store, emit } = setup();
  const next = init();
  next.name = 'From host';
  next.engine.filter.cutoff = 900;
  emit({ kind: 'patch', patch: next });
  assert.equal(store.state.patch.name, 'From host');
  assert.equal(store.state.canUndo, true);
  assert.deepEqual(sent, []);
  store.undo();
  assert.notEqual(store.state.patch.name, 'From host');
  assert.equal(store.state.canUndo, false);
});

test('an outside Patch that fails validation is refused', () => {
  const { store, emit } = setup();
  const bad = init();
  (bad.engine.filter as Record<string, unknown>).cutoff = 'loud';
  emit({ kind: 'patch', patch: bad });
  assert.equal(store.state.canUndo, false);
  assert.notEqual(paramValue(store.state.patch, 'filter.cutoff'), 'loud');
});

test('an outside Macro position moves it with no undo step and no echo', () => {
  const { sent, store, emit } = setup();
  emit({ kind: 'macro', index: 1, value: 0.4 });
  assert.equal(store.state.patch.macros[1]!.value, 0.4);
  assert.equal(store.state.canUndo, false);
  assert.equal(store.state.edited, false);
  assert.deepEqual(sent, []);
});

test('an outside Morph position is shown while Morph is engaged, never undoable, never echoed, and never engages Morph', () => {
  const { sent, store, morph, emit } = setup();
  emit({ kind: 'morphPosition', value: 0.7 });
  assert.equal(morph.state.engaged, false);
  assert.equal(morph.state.position, 0);
  morph.engage({ id: null, name: 'A', patch: store.state.patch, provenance: {} });
  morph.setB({ id: null, name: 'B', patch: init(), provenance: {} });
  sent.length = 0;
  emit({ kind: 'morphPosition', value: 0.7 });
  assert.equal(morph.state.position, 0.7);
  assert.equal(store.state.canUndo, false);
  assert.deepEqual(sent, []);
});

test('unbinding stops outside changes', () => {
  const { store, emit, unbind, listeners } = setup();
  unbind();
  assert.equal(listeners.size, 0);
  emit({ kind: 'macro', index: 0, value: 0.9 });
  assert.notEqual(store.state.patch.macros[0]!.value, 0.9);
});

test('while Morph is engaged an outside Patch load is refused and an outside Macro position still moves', () => {
  const { store, morph, emit } = setup();
  const before = store.state.patch;
  morph.engage({ id: null, name: 'A', patch: before, provenance: {} });
  const next = init();
  next.name = 'From host';
  emit({ kind: 'patch', patch: next });
  assert.equal(store.state.patch, before);
  emit({ kind: 'macro', index: 0, value: 0.6 });
  assert.equal(store.state.patch.macros[0]!.value, 0.6);
});

test('a Patch that comes with a Morph engages it with the new Patch as A, and one that comes without leaves it', () => {
  const { store, morph, emit } = setup();
  const next = init();
  next.name = 'New A';
  const b = init();
  b.name = 'New B';
  emit({ kind: 'patch', patch: next, morph: { b, position: 0.3 } });
  assert.equal(morph.state.engaged, true);
  assert.equal(morph.state.a?.patch.name, 'New A');
  assert.equal(morph.state.b?.name, 'New B');
  assert.equal(morph.state.position, 0.3);
  assert.equal(store.state.morphLocked, true);
  // Engaged already: the next project's Patch replaces A and B even though the editor is locked.
  const later = init();
  later.name = 'Later A';
  emit({ kind: 'patch', patch: later, morph: { b, position: 0.6 } });
  assert.equal(store.state.patch.name, 'Later A');
  assert.equal(morph.state.a?.patch.name, 'Later A');
  assert.equal(morph.state.position, 0.6);
  emit({ kind: 'patch', patch: next, morph: { b: null, position: 0 } });
  assert.equal(morph.state.engaged, false);
  assert.equal(store.state.morphLocked, false);
  assert.equal(store.state.patch.name, 'New A');
});
