import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { createPatchStore } from '../src/state/patchStore.ts';
import { paramValue } from '../src/state/params.ts';
import { loadInit } from '../src/factory/factory.ts';

const num = (id: string) => definition.params.find((p) => p.id === id)!.num;

/** The slice of EngineHost the store uses, recording what the engine was told. */
function fakeHost() {
  const calls: unknown[][] = [];
  return {
    calls,
    setParam: (id: number, value: number) => void calls.push(['setParam', id, value]),
    setMacro: (index: number, value: number) => void calls.push(['setMacro', index, value]),
    loadPatch: (slot: number, blob: ArrayBuffer) => void calls.push(['loadPatch', slot, blob.byteLength]),
    setTempoOverride: (bpm: number) => void calls.push(['setTempoOverride', bpm]),
    setLatch: (on: boolean) => void calls.push(['setLatch', on]),
  };
}
function setup() {
  const host = fakeHost();
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  return { host, store };
}
const cutoff = (s: { state: { patch: PatchJson } }) => paramValue(s.state.patch, 'filter.cutoff');

test('the store owns the current Patch as an immutable value; an edit makes a new one and tells the engine', () => {
  const { store, host } = setup();
  const before = store.state.patch;
  store.setParam('filter.cutoff', 800);
  assert.notEqual(store.state.patch, before);
  assert.equal(paramValue(before, 'filter.cutoff'), 12000, 'the old value is untouched');
  assert.equal(cutoff(store), 800);
  assert.deepEqual(host.calls, [['setParam', num('filter.cutoff'), 800]]);
});

test('edits are clamped; enums and booleans go to the engine as indices and 0/1', () => {
  const { store, host } = setup();
  store.setParam('filter.cutoff', 1e9);
  assert.equal(cutoff(store), 20000);
  store.setParam('voice.mode', 'legato');
  store.setParam('lfo1.sync', true);
  store.setParam('voice.bendRange', 3.6);
  assert.equal(paramValue(store.state.patch, 'voice.bendRange'), 4);
  assert.deepEqual(host.calls.slice(1), [
    ['setParam', num('voice.mode'), 2],
    ['setParam', num('lfo1.sync'), 1],
    ['setParam', num('voice.bendRange'), 4],
  ]);
  const n = host.calls.length;
  store.setParam('voice.mode', 'nonsense');
  assert.equal(host.calls.length, n, 'an invalid enum value is refused');
});

test('a whole drag is one undo step', () => {
  const { store } = setup();
  assert.equal(store.state.canUndo, false);
  for (const v of [100, 200, 300, 400]) store.setParam('filter.cutoff', v);
  store.endGesture();
  assert.equal(store.state.canUndo, true);
  store.undo();
  assert.equal(cutoff(store), 12000);
  assert.equal(store.state.canUndo, false);
  assert.equal(store.state.canRedo, true);
  store.redo();
  assert.equal(cutoff(store), 400);
});

test('undo while a drag is open closes the gesture first', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.undo();
  assert.equal(cutoff(store), 12000);
  store.redo();
  assert.equal(cutoff(store), 100);
});

test('a gesture that ends where it began leaves no step', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.setParam('filter.cutoff', 12000);
  store.endGesture();
  assert.equal(store.state.canUndo, false);
  assert.equal(store.state.edited, false);
});

test('undo and redo send the whole Patch to the engine', () => {
  const { store, host } = setup();
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  host.calls.length = 0;
  store.undo();
  store.redo();
  assert.deepEqual(host.calls.map((c) => c[0]), ['loadPatch', 'loadPatch']);
  assert.equal(host.calls[0]![1], 0);
});

test('a new edit after an undo discards the redo steps', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  store.undo();
  store.setParam('filter.resonance', 50);
  store.endGesture();
  assert.equal(store.state.canRedo, false);
});

test('a Patch load is one undo step, and is not an edit', () => {
  const { store, host } = setup();
  const other = { ...initPatch(definition), name: 'Other' } as PatchJson;
  host.calls.length = 0;
  store.loadPatch(other);
  assert.equal(store.state.patch.name, 'Other');
  assert.equal(store.state.edited, false);
  assert.deepEqual(host.calls.map((c) => c[0]), ['loadPatch']);
  store.undo();
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.edited, false, 'back on the Patch that was loaded');
  store.redo();
  assert.equal(store.state.patch.name, 'Other');
});

test('the edited marker follows the difference from the loaded Patch, undo included', () => {
  const { store } = setup();
  assert.equal(store.state.edited, false);
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  assert.equal(store.state.edited, true);
  store.undo();
  assert.equal(store.state.edited, false);
  store.redo();
  assert.equal(store.state.edited, true);
  store.loadPatch(loadInit().patch);
  assert.equal(store.state.edited, false, 'loading starts clean');
});

test('subscribers are told of every change, and can stop listening', () => {
  const { store } = setup();
  let n = 0;
  const off = store.subscribe(() => n++);
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  assert.ok(n >= 1);
  off();
  const seen = n;
  store.undo();
  assert.equal(n, seen);
});

test('Macro positions are performance controls: undo lays the live ones over the snapshot', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  store.setMacroPosition(0, 0.7);
  assert.equal(store.state.canUndo, true);
  assert.equal(store.state.edited, true);
  store.undo();
  assert.equal(cutoff(store), 12000);
  assert.equal(store.state.edited, false, 'a Macro position is not an edit');
  assert.equal(store.state.patch.macros[0].value, 0.7, 'the live position survives the undo');
  store.redo();
  assert.equal(store.state.patch.macros[0].value, 0.7);
});

test('undoing a Patch load brings back the stored Macro positions with it', () => {
  const { store } = setup();
  const withMacro = structuredClone(loadInit().patch);
  withMacro.macros[1].value = 0.25;
  store.loadPatch(withMacro);
  store.setMacroPosition(1, 0.9);
  store.undo(); // the load, which replaced the positions on purpose
  assert.equal(store.state.patch.macros[1].value, 0, 'the earlier Patch comes back as it was');
  store.redo();
  assert.equal(store.state.patch.macros[1].value, 0.25);
});

test('the history is bounded', () => {
  const host = fakeHost();
  const store = createPatchStore({ host, definition, initial: loadInit().patch, maxHistory: 3 });
  for (let i = 1; i <= 6; i++) {
    store.setParam('filter.cutoff', 100 * i);
    store.endGesture();
  }
  let undone = 0;
  while (store.state.canUndo) {
    store.undo();
    undone++;
  }
  assert.equal(undone, 3);
  assert.equal(cutoff(store), 300);
});

test('moving a Macro is neither an edit nor a step', () => {
  const { store } = setup();
  store.setMacroPosition(0, 0.5);
  assert.equal(store.state.edited, false);
  assert.equal(store.state.canUndo, false);
  store.setParam('filter.cutoff', 100);
  store.setMacroPosition(1, 0.3);
  store.setParam('filter.cutoff', 12000);
  store.endGesture();
  assert.equal(store.state.canUndo, false, 'the drag came back to where it began');
});

test('a Macro position goes to the engine, and is still no edit and no step', () => {
  const { store, host } = setup();
  store.setMacroPosition(2, 0.4);
  assert.deepEqual(host.calls, [['setMacro', 2, 0.4]]);
  store.setMacroPosition(2, 0.4);
  assert.equal(host.calls.length, 1, 'no change, nothing sent');
  store.setMacroPosition(9, 0.4);
  assert.equal(host.calls.length, 1, 'no such Macro');
});

test('assigning a target by moving a parameter is one undoable step, leaves the base alone and reloads the engine', () => {
  const { store, host } = setup();
  const before = store.state.patch;
  for (const v of [10, 30, 60]) assert.equal(store.assignMacroOffset(0, 'fx.reverb.mix', v), 'ok');
  store.endGesture();
  assert.deepEqual(store.state.patch.macros[0].targets, [{ param: 'fx.reverb.mix', amount: 60 }]);
  assert.equal(paramValue(store.state.patch, 'fx.reverb.mix'), paramValue(before, 'fx.reverb.mix'));
  assert.equal(host.calls.filter((c) => c[0] === 'setParam').length, 0, 'the base was not set');
  assert.equal(host.calls.at(-1)![0], 'loadPatch');
  assert.equal(store.state.edited, true);
  store.undo();
  assert.deepEqual(store.state.patch.macros[0].targets, []);
  assert.equal(store.state.canUndo, false);
  store.redo();
  assert.equal(store.state.patch.macros[0].targets.length, 1);
});

test('assigning to a non-float parameter or a full Macro is refused and changes nothing', () => {
  const { store, host } = setup();
  assert.equal(store.assignMacroOffset(0, 'voice.mode', 'mono'), 'not-float');
  assert.equal(store.state.canUndo, false);
  assert.equal(host.calls.length, 0);
  const ids = ['filter.cutoff', 'filter.resonance', 'fx.reverb.mix', 'fx.delay.mix', 'fx.chorus.mix', 'fx.drive.mix', 'noise.level', 'oscA.level'];
  for (const id of ids) {
    const spec = definition.params.find((p) => p.id === id)! as { min: number; max: number };
    assert.equal(store.assignMacroOffset(0, id, paramValue(store.state.patch, id) === spec.max ? spec.min : spec.max), 'ok', id);
  }
  store.endGesture();
  assert.equal(store.assignMacroOffset(0, 'oscB.level', 100), 'full');
  assert.equal(store.state.patch.macros[0].targets.length, 8);
});

test('amount edits, removal and renaming are undoable edits; a removal is its own step', () => {
  const { store, host } = setup();
  store.assignMacroOffset(1, 'fx.reverb.mix', 50);
  store.endGesture();
  store.setMacroTargetAmount(1, 'fx.reverb.mix', -20);
  store.setMacroTargetAmount(1, 'fx.reverb.mix', -40);
  store.endGesture();
  assert.equal(store.state.patch.macros[1].targets[0]!.amount, -40);
  store.renameMacro(1, 'Rain');
  store.endGesture();
  assert.equal(store.state.patch.macros[1].name, 'Rain');
  store.removeMacroTarget(1, 'fx.reverb.mix');
  assert.deepEqual(store.state.patch.macros[1].targets, []);
  assert.equal(host.calls.at(-1)![0], 'loadPatch', 'the engine learns the new targets');
  store.undo();
  assert.equal(store.state.patch.macros[1].targets[0]!.amount, -40);
  store.undo();
  assert.equal(store.state.patch.macros[1].name, '');
  store.undo();
  assert.equal(store.state.patch.macros[1].targets[0]!.amount, 50);
  store.undo();
  assert.deepEqual(store.state.patch.macros[1].targets, []);
});

test('undoing a target edit keeps the live Macro positions and tells the engine the old targets', () => {
  const { store, host } = setup();
  store.assignMacroOffset(0, 'fx.reverb.mix', 50);
  store.endGesture();
  store.setMacroPosition(0, 0.8);
  store.undo();
  assert.equal(store.state.patch.macros[0].value, 0.8);
  assert.deepEqual(store.state.patch.macros[0].targets, []);
  assert.equal(host.calls.at(-1)![0], 'loadPatch');
});

test('a Macro position is clamped to 0..1 and a non-number is ignored', () => {
  const { store, host } = setup();
  store.setMacroPosition(0, 3);
  store.setMacroPosition(1, -2);
  store.setMacroPosition(2, Number.NaN);
  assert.deepEqual(host.calls, [['setMacro', 0, 1]]);
  assert.equal(store.state.patch.macros[0].value, 1);
  assert.equal(store.state.patch.macros[1].value, 0);
});

test('a Pattern edit reaches the engine as a whole Patch, is part of the gesture, and undoes', () => {
  const { store, host } = setup();
  store.setPatternField('mode', 'arp');
  store.setPatternField('order', 'down');
  store.endGesture();
  assert.equal(store.state.patch.pattern.mode, 'arp');
  assert.deepEqual(host.calls.map((c) => c[0]), ['loadPatch', 'loadPatch']);
  assert.equal(store.state.edited, true);
  store.undo();
  assert.equal(store.state.patch.pattern.mode, 'off');
  assert.equal(store.state.patch.pattern.order, 'up');
  assert.equal(store.state.edited, false);
  store.redo();
  assert.equal(store.state.patch.pattern.order, 'down');
});

test('chord, step count and lane edits follow the Pattern rules', () => {
  const { store } = setup();
  store.addChordInterval();
  store.endGesture();
  assert.equal(store.state.patch.pattern.chord.length, 2);
  store.setChordInterval(1, 0); // a duplicate of the first interval
  assert.equal(store.state.patch.pattern.chord.length, 2);
  assert.notEqual(store.state.patch.pattern.chord[1], 0);
  store.removeChordInterval(1);
  assert.deepEqual(store.state.patch.pattern.chord, [0]);
  store.setStepCount(4);
  store.setStepValue(2, 'probability', 40);
  store.endGesture();
  assert.equal(store.state.patch.pattern.steps.length, 4);
  assert.equal(store.state.patch.pattern.steps[2].probability, 40);
  store.undo();
  assert.equal(store.state.patch.pattern.steps.length, 1, 'both were one gesture');
});

test('Tempo is a Patch field, edited and undone like any other', () => {
  const { store, host } = setup();
  assert.equal(store.state.tempo, 120);
  store.setTempo(90);
  store.endGesture();
  assert.equal(store.state.patch.tempo, 90);
  assert.equal(store.state.tempo, 90);
  assert.deepEqual(host.calls.at(-1)!.slice(0, 2), ['loadPatch', 0]);
  store.undo();
  assert.equal(store.state.tempo, 120);
});

test('tempo lock keeps the tempo across Patch loads and clears with the lock', () => {
  const { store, host } = setup();
  store.setTempo(90);
  store.endGesture();
  store.setTempoLock(true);
  assert.equal(store.state.tempoLock, true);
  assert.deepEqual(host.calls.at(-1), ['setTempoOverride', 90]);

  const other = { ...store.state.patch, name: 'Other', tempo: 150 };
  store.loadPatch(other);
  assert.equal(store.state.patch.tempo, 150, 'the loaded Patch keeps its own tempo field');
  assert.equal(store.state.tempo, 90, 'but the locked tempo is the one in force');

  store.setTempo(100); // while locked it moves the lock, not the Patch
  assert.equal(store.state.tempo, 100);
  assert.equal(store.state.patch.tempo, 150);
  assert.deepEqual(host.calls.at(-1), ['setTempoOverride', 100]);

  store.setTempoLock(false);
  assert.deepEqual(host.calls.at(-1), ['setTempoOverride', 0]);
  assert.equal(store.state.tempo, 150);
});

test('Latch is runtime state: sent to the engine, never an undo step or an edit', () => {
  const { store, host } = setup();
  store.setLatch(true);
  assert.equal(store.state.latch, true);
  assert.deepEqual(host.calls.at(-1), ['setLatch', true]);
  assert.equal(store.state.canUndo, false);
  assert.equal(store.state.edited, false);
});

test('markSaved makes the current Patch the unedited baseline without adding an undo step', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 800);
  store.endGesture();
  assert.equal(store.state.edited, true);
  store.markSaved();
  assert.equal(store.state.edited, false);
  assert.equal(store.state.canUndo, true);
  store.setParam('filter.cutoff', 900);
  store.endGesture();
  assert.equal(store.state.edited, true);
});

test('Morph lock: the editor is read-only and undo is suspended, but Macro positions still move', () => {
  const { store, host } = setup();
  store.setParam('filter.cutoff', 800);
  store.endGesture();
  assert.equal(store.state.canUndo, true);
  store.setMorphLocked(true);
  assert.equal(store.state.morphLocked, true);
  assert.equal(store.state.canUndo, false);
  const calls = host.calls.length;
  store.setParam('filter.cutoff', 300);
  store.setTempo(90);
  store.setPatternField('mode', 'arp');
  assert.equal(store.assignMacroOffset(0, 'filter.cutoff', 100), 'locked');
  store.renameMacro(0, 'x');
  store.undo();
  store.redo();
  assert.equal(host.calls.length, calls, 'the engine was told nothing');
  assert.equal(cutoff(store), 800);
  store.setMacroPosition(0, 0.5);
  assert.deepEqual(host.calls.at(-1), ['setMacro', 0, 0.5]);
  store.setMorphLocked(false);
  assert.equal(store.state.canUndo, true, 'the stack was kept');
  store.undo();
  assert.equal(cutoff(store), 12000);
});

test('loading a Patch while Morph is locked is refused', () => {
  const { store } = setup();
  store.setMorphLocked(true);
  const other = { ...store.state.patch, name: 'Other' };
  store.loadPatch(other);
  assert.equal(store.state.patch.name, 'Init');
});

test('leaving Morph loads what was heard as one undo step that does not move the saved baseline', () => {
  const { store, host } = setup();
  const heard = structuredClone(store.state.patch);
  heard.name = 'A x B';
  heard.engine.filter.cutoff = 500;
  store.setMorphLocked(true);
  store.setMorphLocked(false);
  store.loadPatch(heard, { keepBaseline: true });
  assert.equal(host.calls.at(-1)![0], 'loadPatch');
  assert.equal(store.state.edited, true, 'it is not a saved sound');
  assert.equal(store.state.canUndo, true);
  store.undo();
  assert.equal(store.state.patch.name, 'Init');
  assert.equal(store.state.edited, false);
});

test('loading with `replaceLast` swaps the Patch of the last load step: auditioning adds no undo step', () => {
  const { store } = setup();
  const init = store.state.patch;
  const a = { ...init, name: 'A' };
  const b = { ...init, name: 'B' };
  store.loadPatch(a);
  store.loadPatch(b, { replaceLast: true });
  assert.equal(store.state.patch.name, 'B');
  store.undo();
  assert.equal(store.state.patch.name, init.name, 'one undo goes back past the whole Generation');
  assert.equal(store.state.canUndo, false);
  store.redo();
  assert.equal(store.state.patch.name, 'B', 'redo re-applies the Variation last heard');
});

test('`replaceLast` pushes a normal step when the last load was edited afterwards', () => {
  const { store } = setup();
  store.loadPatch({ ...store.state.patch, name: 'A' });
  store.setParam('filter.cutoff', 800);
  store.endGesture();
  store.loadPatch({ ...store.state.patch, name: 'B' }, { replaceLast: true });
  store.undo();
  assert.equal(store.state.patch.name, 'A');
  assert.equal(cutoff(store), 800);
});

// The undo stack handed over as opaque text and taken back (docs/plugin-window.md, Editor and undo; ADR 0005).
const sameSound = (a: PatchJson, b: PatchJson) => JSON.stringify(a) === JSON.stringify(b);

test('the history taken out as text and put into a new store gives the same undo and redo', () => {
  const { store } = setup();
  for (const v of [100, 200, 300]) {
    store.setParam('filter.cutoff', v);
    store.endGesture();
  }
  store.undo();
  const text = store.history();
  assert.equal(typeof text, 'string');
  // A new window on the same instance: the store starts from the Patch the instance holds.
  const reopened = createPatchStore({ host: fakeHost(), definition, initial: store.state.patch });
  assert.equal(reopened.restoreHistory(text), true);
  assert.equal(reopened.state.canUndo, true);
  assert.equal(reopened.state.canRedo, true);
  assert.equal(reopened.state.edited, store.state.edited);
  assert.ok(sameSound(reopened.state.patch, store.state.patch));
  reopened.redo();
  assert.equal(cutoff(reopened), 300);
  for (let i = 0; i < 3; i++) reopened.undo();
  assert.equal(cutoff(reopened), 12000);
  assert.equal(reopened.state.canUndo, false);
  assert.equal(reopened.state.edited, false);
});

test('a Patch that the instance changed while the window was closed is one more step on the restored stack', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  const text = store.history();
  const other = loadInit().patch;
  const changed = { ...other, name: 'From the host' };
  const reopened = createPatchStore({ host: fakeHost(), definition, initial: changed });
  assert.equal(reopened.restoreHistory(text), true);
  assert.equal(reopened.state.patch.name, 'From the host');
  assert.equal(reopened.state.canRedo, false);
  reopened.undo();
  assert.equal(cutoff(reopened), 100, 'back to what the window last showed');
  reopened.undo();
  assert.equal(cutoff(reopened), 12000);
});

test('history that cannot be read changes nothing and is refused', () => {
  const { store } = setup();
  store.setParam('filter.cutoff', 100);
  store.endGesture();
  const good = JSON.parse(store.history()) as { patches: unknown[] };
  const broken = JSON.stringify({ ...good, patches: [{ ...(good.patches[0] as object), tempo: 'fast' }, ...good.patches.slice(1)] });
  for (const text of ['', 'not json', '[]', '{"v":99}', '{"v":1,"patches":5}', broken, store.history().slice(0, 40)]) {
    const target = createPatchStore({ host: fakeHost(), definition, initial: store.state.patch });
    assert.equal(target.restoreHistory(text), false, text.slice(0, 30));
    assert.equal(target.state.canUndo, false);
    assert.equal(target.state.canRedo, false);
  }
});

test('the text holds each Patch once, so a long stack stays small', () => {
  const { store } = setup();
  const alone = JSON.stringify(store.state.patch).length;
  for (let i = 1; i <= 30; i++) {
    store.setParam('filter.cutoff', 100 + i);
    store.endGesture();
  }
  assert.ok(store.history().length < alone * 40, `${store.history().length} for ${alone} a Patch`);
});

test('the history revision moves with undo, redo and new steps, and not with Macro positions', () => {
  const { store } = setup();
  const at = () => store.state.historyRevision;
  const start = at();
  store.setMacroPosition(0, 0.5);
  assert.equal(at(), start);
  store.setParam('filter.cutoff', 100);
  assert.equal(at(), start, 'a step is made when the gesture ends');
  store.endGesture();
  const stepped = at();
  assert.notEqual(stepped, start);
  store.undo();
  assert.notEqual(at(), stepped);
  const undone = at();
  store.redo();
  assert.notEqual(at(), undone);
});

test('an edit that ends is committed to a host that keeps the Patch, once, and nothing is committed for no change', () => {
  const committed: PatchJson[] = [];
  const host = { ...fakeHost(), commitEdit: (_blob: ArrayBuffer, patch: PatchJson) => void committed.push(patch) };
  const store = createPatchStore({ host, definition, initial: loadInit().patch });
  store.setParam('filter.cutoff', 100);
  store.setParam('filter.cutoff', 200);
  assert.equal(committed.length, 0, 'not while the drag goes on');
  store.endGesture();
  assert.equal(committed.length, 1);
  assert.equal(paramValue(committed[0]!, 'filter.cutoff'), 200);
  store.endGesture();
  store.setParam('filter.cutoff', 200);
  store.endGesture();
  assert.equal(committed.length, 1);
  store.renameMacro(0, 'Dust');
  store.endGesture();
  assert.equal(committed.length, 2, 'a rename is an edit too');
  assert.equal(committed[1]!.macros[0]!.name, 'Dust');
});
