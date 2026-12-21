// The Library's storage seam: the Library talks to a `LibraryStorage`, never to IndexedDB. The in-memory backend proves the
// interface is enough; the IndexedDB backend passes the same contract.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import type { PatchJson } from '@otomancer/schema';
import { createLibrary } from '../src/library/library.ts';
import type { LibraryEnvironment } from '../src/library/library.ts';
import { createMemoryBackend } from '../src/library/memory-storage.ts';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import type { LibraryStorage } from '../src/library/storage.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';

const patchNamed = (name: string): PatchJson => ({ ...structuredClone(loadInit().patch), name });
const settle = () => new Promise((r) => setTimeout(r, 10));

function envOn(open: () => Promise<LibraryStorage>): LibraryEnvironment {
  let n = 0;
  return { storage: open, local: null, storageManager: null, now: () => 1000 + n, uuid: () => `id-${++n}` };
}

const backends: [string, () => () => Promise<LibraryStorage>][] = [
  ['memory', () => createMemoryBackend().open],
  ['indexeddb', () => { const idb = new IDBFactory(); return () => indexedDbStorage(idb, null); }],
];

for (const [name, make] of backends) {
  test(`${name} storage: put, getAll, delete, deleteMany and clear per store`, async () => {
    const s = await make()();
    await s.put('entries', { id: 'a' });
    await s.put('entries', { id: 'b' });
    await s.put('entries', { id: 'c' });
    await s.put('generations', { id: 'g' });
    await s.put('entries', { id: 'a', v: 2 });
    assert.deepEqual((await s.getAll<{ id: string }>('entries')).map((e) => e.id).sort(), ['a', 'b', 'c']);
    await s.delete('entries', 'b');
    await s.deleteMany('entries', ['a']);
    assert.deepEqual(await s.getAll('entries'), [{ id: 'c' }]);
    await s.clear('generations');
    assert.deepEqual(await s.getAll('generations'), []);
    s.close();
  });
}

test('a Library runs on in-memory storage and a reopened Library finds its entries', async () => {
  const backend = createMemoryBackend();
  const a = createLibrary(envOn(backend.open), loadFactory());
  await a.open();
  const item = await a.addEntry({ origin: 'saved', patch: patchNamed('Mem'), provenance: {} });
  a.close();
  const b = createLibrary(envOn(backend.open), loadFactory());
  await b.open();
  assert.equal(b.state.items.find((i) => i.id === item.id)?.name, 'Mem');
  assert.equal(b.state.writeFailed, false);
});

test('a change in one Library reaches another over the same storage, and a closed Library hears nothing', async () => {
  const backend = createMemoryBackend();
  const a = createLibrary(envOn(backend.open), loadFactory());
  const b = createLibrary(envOn(backend.open), loadFactory());
  await a.open();
  await b.open();
  const item = await a.addEntry({ origin: 'saved', patch: patchNamed('Shared'), provenance: {} });
  await settle();
  assert.ok(b.state.items.some((i) => i.id === item.id));
  b.close();
  await a.addEntry({ origin: 'saved', patch: patchNamed('After'), provenance: {} });
  await settle();
  assert.ok(!b.state.items.some((i) => i.name === 'After'));
});

test('a storage that cannot open leaves the Library in memory with the write-failed banner', async () => {
  const lib = createLibrary(envOn(() => Promise.reject(new Error('denied'))), loadFactory());
  await lib.open();
  assert.equal(lib.state.writeFailed, true);
  const item = await lib.addEntry({ origin: 'saved', patch: patchNamed('Kept'), provenance: {} });
  assert.ok(lib.state.items.some((i) => i.id === item.id));
});
