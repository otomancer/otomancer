import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepTarget, visibleItems } from '../src/library/browse.ts';
import type { Origin, RailItem } from '../src/library/entry.ts';

let n = 0;
const item = (over: Partial<RailItem> & { origin: Origin }): RailItem => ({
  id: `i${++n}`,
  createdAt: n,
  name: `Sound ${n}`,
  favourite: false,
  factory: over.origin === 'factory',
  provenance: {},
  macroNames: [],
  patch: {},
  ...over,
});

const items = [
  item({ origin: 'factory', createdAt: 0, name: 'Init' }),
  item({ origin: 'variation', createdAt: 10, name: 'Glass', provenance: { prompt: 'a glassy pad', explanation: 'bright and airy' }, macroNames: ['Brightness'] }),
  item({ origin: 'variation', createdAt: 20, name: 'Bass', favourite: true, provenance: { prompt: 'a bass', refinements: ['more growl'] } }),
  item({ origin: 'capture', createdAt: 30, name: 'Between' }),
  item({ origin: 'imported', createdAt: 40, name: 'Shared' }),
  item({ origin: 'saved', createdAt: 50, name: 'Glass v2' }),
];
const names = (l: readonly RailItem[]) => l.map((i) => i.name);

test('All lists everything newest first, factory Patches last', () => {
  assert.deepEqual(names(visibleItems(items, 'all', '')), ['Glass v2', 'Shared', 'Between', 'Bass', 'Glass', 'Init']);
});

test('each filter shows its own origin; Favourites shows favourites of any origin', () => {
  assert.deepEqual(names(visibleItems(items, 'history', '')), ['Bass', 'Glass']);
  assert.deepEqual(names(visibleItems(items, 'favourites', '')), ['Bass']);
  assert.deepEqual(names(visibleItems(items, 'factory', '')), ['Init']);
  assert.deepEqual(names(visibleItems(items, 'captured', '')), ['Between']);
  assert.deepEqual(names(visibleItems(items, 'imported', '')), ['Shared']);
  assert.deepEqual(names(visibleItems(items, 'saved', '')), ['Glass v2']);
});

test('search covers name, Prompt, Refinement chain, Explanation and Macro names, case-insensitively, within the filter', () => {
  assert.deepEqual(names(visibleItems(items, 'all', 'GLASS')), ['Glass v2', 'Glass']);
  assert.deepEqual(names(visibleItems(items, 'all', 'glassy pad')), ['Glass']);
  assert.deepEqual(names(visibleItems(items, 'all', 'growl')), ['Bass']);
  assert.deepEqual(names(visibleItems(items, 'all', 'airy')), ['Glass']);
  assert.deepEqual(names(visibleItems(items, 'all', 'brightness')), ['Glass']);
  assert.deepEqual(names(visibleItems(items, 'history', 'glass')), ['Glass']);
  assert.deepEqual(visibleItems(items, 'all', 'zzz'), []);
});

test('← / → move through the visible list without wrapping', () => {
  const list = visibleItems(items, 'history', '');
  const [bass, glass] = list;
  assert.deepEqual(stepTarget(list, bass!.id, 1, false), { kind: 'load', item: glass });
  assert.deepEqual(stepTarget(list, glass!.id, -1, false), { kind: 'load', item: bass });
  assert.deepEqual(stepTarget(list, glass!.id, 1, false), { kind: 'none' });
  assert.deepEqual(stepTarget(list, bass!.id, -1, false), { kind: 'none' });
});

test('when the current Patch is not in the list, → starts at the first row and ← at the last', () => {
  const list = visibleItems(items, 'history', '');
  assert.deepEqual(stepTarget(list, 'elsewhere', 1, false), { kind: 'load', item: list[0] });
  assert.deepEqual(stepTarget(list, null, -1, false), { kind: 'load', item: list[1] });
  assert.deepEqual(stepTarget([], null, 1, false), { kind: 'none' });
});

test('stepping is refused while Morph is engaged', () => {
  const list = visibleItems(items, 'all', '');
  assert.deepEqual(stepTarget(list, list[0]!.id, 1, true), { kind: 'refused', reason: 'morph' });
});

test('search finds the Image reading', () => {
  const list = [item({ origin: 'variation', name: 'Rain', provenance: { imageReading: 'A harbour at dawn, cold light.' } }), item({ origin: 'variation', name: 'Other' })];
  assert.deepEqual(visibleItems(list, 'all', 'harbour').map((i) => i.name), ['Rain']);
});
