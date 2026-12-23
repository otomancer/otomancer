import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { createLibrary } from '../src/library/library.ts';
import type { LibraryEnvironment } from '../src/library/library.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { decodeShare, encodeShare, exportPatch } from '../src/library/transfer.ts';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import { openDb } from '../src/library/idb.ts';

const patchNamed = (name: string, tempo = 120): PatchJson => ({ ...structuredClone(loadInit().patch), name, tempo });

function memoryLocal(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
}
function envOn(idb: IDBFactory, prefix = 'id'): LibraryEnvironment {
  let n = 0;
  return { storage: () => indexedDbStorage(idb, null), local: memoryLocal(), storageManager: null, now: () => 1000 + n, uuid: () => `${prefix}-${++n}` };
}
async function opened(idb = new IDBFactory(), prefix = 'id') {
  const lib = createLibrary(envOn(idb, prefix), loadFactory());
  await lib.open();
  return lib;
}

test('importing a bare Patch creates an imported entry; a second import selects the existing one', async () => {
  const lib = await opened();
  const first = await lib.importText(exportPatch(patchNamed('Glass', 100)));
  assert.deepEqual({ imported: first.imported, present: first.alreadyPresent, rejected: first.rejected.length }, { imported: 1, present: 0, rejected: 0 });
  const entry = lib.state.items.find((i) => i.id === first.selectedId)!;
  assert.equal(entry.origin, 'imported');
  assert.equal(entry.name, 'Glass');

  const again = await lib.importText(exportPatch(patchNamed('Glass, renamed', 100)));
  assert.deepEqual({ imported: again.imported, present: again.alreadyPresent }, { imported: 0, present: 1 });
  assert.equal(again.selectedId, first.selectedId, 'same sound under another name selects the existing entry');
  assert.equal(lib.state.items.filter((i) => i.origin === 'imported').length, 1);
});

test('a Patch identical to a factory Patch selects the factory row', async () => {
  const lib = await opened();
  const r = await lib.importText(exportPatch(loadInit().patch));
  assert.equal(r.alreadyPresent, 1);
  assert.equal(r.selectedId, 'factory:init');
});

test('Patch with provenance keeps the text of the provenance on the imported entry', async () => {
  const lib = await opened();
  const r = await lib.importText(exportPatch(patchNamed('P', 99), { prompt: 'a pad', explanation: 'soft' }));
  assert.deepEqual(lib.state.items.find((i) => i.id === r.selectedId)!.provenance, { prompt: 'a pad', explanation: 'soft' });
});

test('a rejected file is listed with its reason and stores nothing', async () => {
  const lib = await opened();
  const r = await lib.importText(JSON.stringify({ ...patchNamed('Bad'), surprise: 1 }));
  assert.equal(r.imported, 0);
  assert.equal(r.rejected.length, 1);
  assert.match(r.rejected[0]!.reason, /unknown key/);
  assert.equal(lib.state.items.filter((i) => !i.factory).length, 0);
});

test('a backup round-trips entries, labels, generations and favourites into an empty Library', async () => {
  const source = await opened(new IDBFactory(), 'a');
  const one = await source.addEntry({ origin: 'variation', patch: patchNamed('One', 90), provenance: { prompt: 'p', links: { generation: 'g-1', variation: 0 } } });
  await source.addEntry({ origin: 'saved', patch: patchNamed('Two', 91), provenance: {} });
  await source.rename(one.id, 'Uno');
  await source.setFavourite(one.id, true);
  await source.setFavourite('factory:init', true);
  const backup = await source.backup();

  const target = await opened(new IDBFactory(), 'b');
  const r = await target.importText(backup);
  assert.deepEqual({ imported: r.imported, present: r.alreadyPresent, rejected: r.rejected.length }, { imported: 2, present: 0, rejected: 0 });
  const restored = target.state.items.find((i) => i.id === one.id)!;
  assert.equal(restored.name, 'Uno');
  assert.equal(restored.favourite, true);
  assert.equal(restored.origin, 'variation');
  assert.deepEqual(restored.provenance, { prompt: 'p', links: { generation: 'g-1', variation: 0 } }, 'a backup keeps local ids');
  assert.equal(target.state.items.find((i) => i.id === 'factory:init')!.favourite, true);
});

test('a backup merge skips ids that already exist and keeps the local label', async () => {
  const idb = new IDBFactory();
  const lib = await opened(idb);
  const a = await lib.addEntry({ origin: 'saved', patch: patchNamed('Keep', 80), provenance: {} });
  const backup = await lib.backup();
  await lib.rename(a.id, 'Renamed since');
  const r = await lib.importText(backup);
  assert.deepEqual({ imported: r.imported, present: r.alreadyPresent }, { imported: 0, present: 1 });
  assert.equal(lib.state.items.find((i) => i.id === a.id)!.name, 'Renamed since');
});

test('backup entries are validated one by one: a bad or newer entry is rejected, the rest imported', async () => {
  const lib = await opened();
  const mk = (id: string, patch: unknown) => ({ id, createdAt: 5, origin: 'saved', patch, provenance: {}, label: { name: id, favourite: false } });
  const file = JSON.stringify({
    format: 'otomancer-library',
    version: 1,
    exportedAt: 'x',
    entries: [mk('good', patchNamed('Good')), mk('newer', { ...patchNamed('N'), schemaVersion: definition.schemaVersion + 1 }), mk('broken', { nope: true }), { id: 5 }],
    generations: [],
    favourites: [],
  });
  const r = await lib.importText(file);
  assert.equal(r.imported, 1);
  assert.equal(r.rejected.length, 3);
  assert.ok(r.rejected.some((x) => /newer version/.test(x.reason)));
});

test('a backup restores Generation records, skipping ids that exist', async () => {
  const idb = new IDBFactory();
  const lib = await opened(idb);
  const db = await openDb(idb);
  await db.put('generations', { id: 'gen-1', kind: 'new', prompt: 'x' });
  const backup = await lib.backup();
  assert.equal((JSON.parse(backup) as { generations: unknown[] }).generations.length, 1);
  await db.clear('generations');
  const r = await lib.importText(backup);
  assert.equal(r.imported, 0);
  assert.deepEqual(await db.getAll('generations'), [{ id: 'gen-1', kind: 'new', prompt: 'x' }]);
  db.close();
});

test('saving a shared Patch makes an imported entry once, and selects it the second time', async () => {
  const lib = await opened();
  const shared = await decodeShare(await encodeShare(patchNamed('Shared', 77), { prompt: 'sky' }));
  assert.ok(shared.ok);
  const first = await lib.importPatch(shared.patch, shared.provenance);
  const second = await lib.importPatch(shared.patch, shared.provenance);
  assert.equal(first.imported, 1);
  assert.equal(second.alreadyPresent, 1);
  assert.equal(second.selectedId, first.selectedId);
});

test('no API key or setting reaches a backup, a single-sound export or a share link', async () => {
  const secret = 'sk-ant-SECRET-1234567890';
  const local = memoryLocal({
    'otomancer.keys': JSON.stringify({ version: 1, anthropic: secret }),
    'otomancer.settings': JSON.stringify({ version: 1, tempoLock: true, midiDevice: 'SETTING-SENTINEL' }),
  });
  const lib = createLibrary({ ...envOn(new IDBFactory()), local }, loadFactory());
  await lib.open();
  const item = await lib.addEntry({ origin: 'variation', patch: patchNamed('Keyed', 66), provenance: { prompt: 'a prompt', provider: 'anthropic', model: 'm' } });
  const read = lib.read(item.id);
  assert.ok(read.ok);
  const outputs = [await lib.backup(), exportPatch(read.patch), exportPatch(read.patch, item.provenance), await encodeShare(read.patch, item.provenance)];
  const inflated = await (async () => {
    const r = await decodeShare(outputs[3]!);
    return JSON.stringify(r);
  })();
  for (const out of [...outputs, inflated]) {
    assert.ok(!out.includes(secret), 'the key text must not appear');
    assert.ok(!/otomancer\.(keys|settings)|SETTING-SENTINEL|tempoLock/.test(out), 'settings must not appear');
  }
});

test('a backup entry at the current version is stored clamped, like every imported Patch', async () => {
  const lib = await opened();
  const entry = { id: 'wild', createdAt: 5, origin: 'saved', patch: { ...patchNamed('Wild'), tempo: 9999 }, provenance: {}, label: { name: 'Wild', favourite: false } };
  const r = await lib.importText(JSON.stringify({ format: 'otomancer-library', version: 1, entries: [entry], generations: [], favourites: [] }));
  assert.equal(r.imported, 1);
  assert.equal((lib.state.items.find((i) => i.id === 'wild')!.patch as { tempo: number }).tempo, definition.tempo.max);
});

// The Reference image in the Library ([Reference image, What is kept](../../docs/reference-image.md#what-is-kept)).
const READING = 'Rain on a window at night, slow and blue.';
const THUMB = '/9j/AAAA-thumbnail-bytes';

test('the Image reading is in a single-sound export and a share link only with provenance, and no image ever is', async () => {
  const lib = await opened();
  const item = await lib.addEntry({ origin: 'variation', patch: patchNamed('Rain', 70), provenance: { imageReading: READING, explanation: 'blue' } });
  const read = lib.read(item.id);
  assert.ok(read.ok);
  assert.equal(exportPatch(read.patch).includes('Rain on a window'), false);
  const bare = await decodeShare(await encodeShare(read.patch));
  assert.ok(bare.ok);
  assert.equal(bare.provenance, undefined);
  const withProvenance = JSON.parse(exportPatch(read.patch, item.provenance));
  assert.equal(withProvenance.provenance.imageReading, READING);
  const shared = await decodeShare(await encodeShare(read.patch, item.provenance));
  assert.ok(shared.ok);
  assert.equal(shared.provenance?.imageReading, READING);
  assert.equal(JSON.stringify(withProvenance).includes('thumbnail'), false);
});

test('a backup carries the Image reading, the capture parents and the one thumbnail of a record, and restores them; an image-only record is valid', async () => {
  const lib = await opened(new IDBFactory(), 'a');
  const item = await lib.addEntry({
    origin: 'capture',
    patch: patchNamed('Cap', 71),
    provenance: { imageReading: READING, capture: { position: 0.5, parents: [{ name: 'P', imageReading: READING }, { name: 'Q' }] } },
  });
  const record = { id: 'g-img', text: '', thumbnail: THUMB, variations: [] };
  await lib.addGeneration(record);
  const backup = await lib.backup();
  assert.ok(backup.includes(THUMB));
  const other = await opened(new IDBFactory(), 'b');
  const summary = await other.importText(backup);
  assert.equal(summary.imported, 1);
  const restored = other.state.items.find((i) => i.id === item.id)!;
  assert.equal(restored.provenance.imageReading, READING);
  assert.equal(restored.provenance.capture?.parents[0]?.imageReading, READING);
  const again = await other.backup();
  const records = JSON.parse(again).generations as { id: string; text: string; thumbnail?: string }[];
  assert.deepEqual(records.map((g) => [g.id, g.text, g.thumbnail]), [['g-img', '', THUMB]]);
});

test('a backup made before the Image reading existed still loads', async () => {
  const lib = await opened();
  const entry = { id: 'old', createdAt: 5, origin: 'variation', patch: patchNamed('Old'), provenance: { prompt: 'p' }, label: { name: 'Old', favourite: false } };
  const r = await lib.importText(JSON.stringify({ format: 'otomancer-library', version: 1, entries: [entry], generations: [{ id: 'g', kind: 'new', text: 'p', variations: [] }], favourites: [] }));
  assert.equal(r.imported, 1);
  assert.equal(lib.state.items.find((i) => i.id === 'old')!.provenance.imageReading, undefined);
});

test('a backup record with a malformed thumbnail is restored without it, and a good one is kept', async () => {
  const lib = await opened();
  const bad = [
    { id: 'g-num', text: 'a', thumbnail: 42, variations: [] },
    { id: 'g-obj', text: 'b', thumbnail: { x: 1 }, variations: [] },
    { id: 'g-html', text: 'c', thumbnail: '<script>alert(1)</script>', variations: [] },
    { id: 'g-huge', text: 'd', thumbnail: 'A'.repeat(200_000), variations: [] },
    { id: 'g-ok', text: 'e', thumbnail: '/9j/4AAQSkZJRgABAQ==', variations: [] },
  ];
  const r = await lib.importText(JSON.stringify({ format: 'otomancer-library', version: 1, entries: [], generations: bad, favourites: [] }));
  assert.ok(r);
  const records = JSON.parse(await lib.backup()).generations as { id: string; text: string; thumbnail?: unknown }[];
  const byId = new Map(records.map((g) => [g.id, g]));
  for (const id of ['g-num', 'g-obj', 'g-html', 'g-huge']) {
    assert.ok(byId.has(id), id);
    assert.equal('thumbnail' in byId.get(id)!, false, id);
  }
  assert.equal(byId.get('g-ok')!.thumbnail, '/9j/4AAQSkZJRgABAQ==');
});
