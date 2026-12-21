import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { createPatchStore } from '../src/state/patchStore.ts';
import { keepHistory } from '../src/state/historyKeeping.ts';
import { loadInit } from '../src/factory/factory.ts';

const host = () => ({ setParam() {}, setMacro() {}, loadPatch() {}, setTempoOverride() {}, setLatch() {} });

test('every change to the undo stack is handed over, as text the store takes back, and nothing else is', () => {
  const store = createPatchStore({ host: host(), definition, initial: loadInit().patch });
  const saved: string[] = [];
  const stop = keepHistory(store, (text) => saved.push(text));
  store.setMacroPosition(0, 0.5);
  store.setParam('filter.cutoff', 100);
  assert.equal(saved.length, 0, 'not while a drag goes on, and not for a Macro position');
  store.endGesture();
  assert.equal(saved.length, 1);
  store.undo();
  assert.equal(saved.length, 2);
  store.redo();
  assert.equal(saved.length, 3);
  const again = createPatchStore({ host: host(), definition, initial: store.state.patch });
  assert.equal(again.restoreHistory(saved.at(-1)!), true);
  assert.equal(again.state.canUndo, true);
  stop();
  store.undo();
  assert.equal(saved.length, 3, 'stopped');
});

test('a restored history is not handed over again until it changes', () => {
  const first = createPatchStore({ host: host(), definition, initial: loadInit().patch });
  first.setParam('filter.cutoff', 100);
  first.endGesture();
  const reopened = createPatchStore({ host: host(), definition, initial: first.state.patch });
  reopened.restoreHistory(first.history());
  const saved: string[] = [];
  keepHistory(reopened, (text) => saved.push(text));
  reopened.setMacroPosition(1, 0.3);
  assert.equal(saved.length, 0);
  reopened.undo();
  assert.equal(saved.length, 1);
});
