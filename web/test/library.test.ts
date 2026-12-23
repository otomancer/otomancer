import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { createLibrary } from '../src/library/library.ts';
import type { LibraryEnvironment, StorageManagerLike } from '../src/library/library.ts';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import type { ChannelLike } from '../src/library/idb-storage.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { openDb } from '../src/library/idb.ts';

const factory = () => loadFactory();
const patchNamed = (name: string): PatchJson => ({ ...structuredClone(loadInit().patch), name });

function memoryLocal(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v) };
}
function fakeStorageManager(persisted = false): StorageManagerLike & { persistCalls: number } {
  const m = {
    persistCalls: 0,
    persist: async () => {
      m.persistCalls++;
      return true;
    },
    persisted: async () => persisted,
    estimate: async () => ({ usage: 1234, quota: 99999 }),
  };
  return m;
}
/** Environments share one fake IndexedDB, like two tabs of one browser. */
function envOn(idb: IDBFactory, extra: Partial<LibraryEnvironment> & { indexedDB?: IDBFactory | null; openChannel?: (() => ChannelLike) | null } = {}): LibraryEnvironment & { local: ReturnType<typeof memoryLocal> } {
  let n = 0;
  const { indexedDB: factory = idb, openChannel = null, ...rest } = extra;
  return { storage: factory ? () => indexedDbStorage(factory, openChannel) : null, local: memoryLocal(), storageManager: null, now: () => 1000 + n, uuid: () => `id-${++n}`, ...rest } as never;
}

test('an entry is stored, survives a reopen, and carries origin, provenance and label', async () => {
  const idb = new IDBFactory();
  const a = createLibrary(envOn(idb), factory());
  await a.open();
  const item = await a.addEntry({ origin: 'variation', patch: patchNamed('Glass'), provenance: { prompt: 'a glassy pad', explanation: 'bright' } });
  a.close();

  const b = createLibrary(envOn(idb), factory());
  await b.open();
  const found = b.state.items.find((i) => i.id === item.id)!;
  assert.equal(found.name, 'Glass');
  assert.equal(found.origin, 'variation');
  assert.deepEqual(found.provenance, { prompt: 'a glassy pad', explanation: 'bright' });
  assert.equal(found.favourite, false);
});

test('factory Patches appear in the view but are never copied to IndexedDB', async () => {
  const idb = new IDBFactory();
  const lib = createLibrary(envOn(idb), factory());
  await lib.open();
  assert.ok(lib.state.items.some((i) => i.id === 'factory:init' && i.origin === 'factory' && i.factory));
  await lib.addEntry({ origin: 'imported', patch: patchNamed('x'), provenance: {} });
  const db = await openDb(idb);
  const stored = await db.getAll<{ id: string }>('entries');
  assert.equal(stored.length, 1);
  assert.ok(!stored.some((e) => e.id.startsWith('factory:')));
});

test('rename and favourite change only the label; the stored Patch keeps its name and a read carries the label name', async () => {
  const idb = new IDBFactory();
  const lib = createLibrary(envOn(idb), factory());
  await lib.open();
  const item = await lib.addEntry({ origin: 'variation', patch: patchNamed('LLM Name'), provenance: {} });
  await lib.rename(item.id, '  My Pad ');
  await lib.setFavourite(item.id, true);
  const now = lib.state.items.find((i) => i.id === item.id)!;
  assert.equal(now.name, 'My Pad');
  assert.equal(now.favourite, true);
  assert.equal((now.patch as { name: string }).name, 'LLM Name');
  const out = lib.read(item.id);
  assert.ok(out.ok && out.patch.name === 'My Pad');

  await lib.rename(item.id, '   '); // an empty name is ignored
  assert.equal(lib.state.items.find((i) => i.id === item.id)!.name, 'My Pad');

  const again = createLibrary(envOn(idb), factory());
  await again.open();
  assert.equal(again.state.items.find((i) => i.id === item.id)!.name, 'My Pad');
  assert.equal(again.state.items.find((i) => i.id === item.id)!.favourite, true);
});

test('a factory Patch cannot be renamed or deleted; its favourite is stored as an id and a missing id is dropped silently', async () => {
  const local = memoryLocal();
  const env = envOn(new IDBFactory(), { local });
  const lib = createLibrary(env, factory());
  await lib.open();
  await lib.rename('factory:init', 'Hacked');
  await lib.remove('factory:init');
  assert.equal(lib.state.items.find((i) => i.id === 'factory:init')!.name, 'Init');
  await lib.setFavourite('factory:init', true);
  assert.equal(lib.state.items.find((i) => i.id === 'factory:init')!.favourite, true);
  assert.deepEqual(JSON.parse(local.data['otomancer.factory-favourites']!), ['factory:init']);

  local.data['otomancer.factory-favourites'] = JSON.stringify(['factory:init', 'factory:gone']);
  const next = createLibrary(envOn(new IDBFactory(), { local }), factory());
  await next.open();
  assert.equal(next.state.items.find((i) => i.id === 'factory:init')!.favourite, true);
  assert.ok(!next.state.items.some((i) => i.id === 'factory:gone'));
});

test('saving an edit makes a saved entry with the source provenance plus "edited from <name>"', async () => {
  const lib = createLibrary(envOn(new IDBFactory()), factory());
  await lib.open();
  const source = await lib.addEntry({ origin: 'variation', patch: patchNamed('Glass'), provenance: { prompt: 'a glassy pad', model: 'm1' } });
  await lib.rename(source.id, 'Glassy');
  const saved = await lib.saveEdit(patchNamed('Glassy'), source.id);
  assert.equal(saved.origin, 'saved');
  assert.equal(saved.provenance.prompt, 'a glassy pad');
  assert.equal(saved.provenance.editedFrom, 'Glassy');
  assert.equal(saved.provenance.links?.source, source.id);
  assert.notEqual(saved.id, source.id);
  assert.equal(lib.state.items.find((i) => i.id === source.id)!.provenance.editedFrom, undefined); // the source never changes

  const fromFactory = await lib.saveEdit(patchNamed('Init edit'), 'factory:init');
  assert.equal(fromFactory.provenance.editedFrom, 'Init');
  const orphan = await lib.saveEdit(patchNamed('Orphan'), 'deleted-id');
  assert.deepEqual(orphan.provenance, {});
});

test('a newer schemaVersion on read is rejected; an unreadable entry too; migrations run on read without rewriting the store', async () => {
  const idb = new IDBFactory();
  const db = await openDb(idb);
  const base = { createdAt: 5, origin: 'imported', provenance: {} };
  await db.put('entries', { ...base, id: 'future', patch: { ...patchNamed('F'), schemaVersion: definition.schemaVersion + 1 }, label: { name: 'F', favourite: false } });
  await db.put('entries', { ...base, id: 'broken', patch: { schemaVersion: 1, name: 'B' }, label: { name: 'B', favourite: false } });
  await db.put('entries', { ...base, id: 'fine', patch: patchNamed('Fine'), label: { name: 'Fine', favourite: false } });
  db.close();
  const lib = createLibrary(envOn(idb), factory());
  await lib.open();
  assert.deepEqual(lib.read('future'), { ok: false, reason: 'newer' });
  assert.deepEqual(lib.read('broken'), { ok: false, reason: 'invalid' });
  assert.deepEqual(lib.read('nope'), { ok: false, reason: 'missing' });
  assert.ok(lib.read('fine').ok);
});

test('delete removes one entry; Clear history keeps favourites and other origins and wipes Generation records', async () => {
  const idb = new IDBFactory();
  const lib = createLibrary(envOn(idb), factory());
  await lib.open();
  const v1 = await lib.addEntry({ origin: 'variation', patch: patchNamed('v1'), provenance: {} });
  const v2 = await lib.addEntry({ origin: 'variation', patch: patchNamed('v2'), provenance: {} });
  const fav = await lib.addEntry({ origin: 'variation', patch: patchNamed('fav'), provenance: {} });
  const saved = await lib.addEntry({ origin: 'saved', patch: patchNamed('saved'), provenance: {} });
  await lib.setFavourite(fav.id, true);
  const db = await openDb(idb);
  await db.put('generations', { id: 'g1', kind: 'new' });

  await lib.remove(v1.id);
  assert.ok(!lib.state.items.some((i) => i.id === v1.id));
  await lib.clearHistory();
  const ids = lib.state.items.map((i) => i.id);
  assert.ok(!ids.includes(v2.id));
  assert.ok(ids.includes(fav.id) && ids.includes(saved.id) && ids.includes('factory:init'));
  assert.deepEqual(await db.getAll('generations'), []);
  assert.deepEqual((await db.getAll<{ id: string }>('entries')).map((e) => e.id).sort(), [fav.id, saved.id].sort());
});

test('persistence is requested once, on the first stored entry', async () => {
  const sm = fakeStorageManager();
  const lib = createLibrary(envOn(new IDBFactory(), { storageManager: sm }), factory());
  await lib.open();
  assert.equal(sm.persistCalls, 0);
  await lib.addEntry({ origin: 'saved', patch: patchNamed('a'), provenance: {} });
  await lib.addEntry({ origin: 'saved', patch: patchNamed('b'), provenance: {} });
  assert.equal(sm.persistCalls, 1);
  assert.deepEqual(await lib.storageStatus(), { persisted: false, usage: 1234, quota: 99999 });
});

test('a failed write keeps the sound in memory and raises writeFailed; the next good write clears it; the backup still holds it', async () => {
  const lib = createLibrary(envOn(new IDBFactory()), factory());
  await lib.open();
  const unstorable = { ...patchNamed('Kept'), poison: () => 1 } as unknown as PatchJson; // a function cannot be cloned into IndexedDB
  const kept = await lib.addEntry({ origin: 'variation', patch: unstorable, provenance: { prompt: 'p' } });
  assert.equal(lib.state.writeFailed, true);
  assert.ok(lib.state.items.some((i) => i.id === kept.id));
  assert.deepEqual(JSON.parse(await lib.backup()).entries.map((e: { id: string }) => e.id), [kept.id]);

  await lib.addEntry({ origin: 'saved', patch: patchNamed('ok'), provenance: {} });
  assert.equal(lib.state.writeFailed, false);
  const backup = JSON.parse(await lib.backup());
  assert.equal(backup.format, 'otomancer-library');
  assert.equal(backup.version, 1);
  assert.ok(lib.state.items.some((i) => i.id === kept.id)); // still in memory
});

test('an IndexedDB that cannot be opened leaves the Library usable in memory', async () => {
  const denied = { open: () => { throw new Error('denied'); } } as unknown as IDBFactory;
  const lib = createLibrary(envOn(new IDBFactory(), { indexedDB: denied }), factory());
  await lib.open();
  assert.equal(lib.state.writeFailed, true);
  const item = await lib.addEntry({ origin: 'variation', patch: patchNamed('Kept'), provenance: {} });
  assert.ok(lib.read(item.id).ok);
});

test('eviction: an empty Library that was not empty, with persistence not granted, is reported', async () => {
  const local = memoryLocal();
  const idb = new IDBFactory();
  const first = createLibrary(envOn(idb, { local }), factory());
  await first.open();
  await first.addEntry({ origin: 'saved', patch: patchNamed('a'), provenance: {} });
  first.close();
  assert.equal(local.data['otomancer.library-nonempty'], '1');

  const cleared = createLibrary(envOn(new IDBFactory(), { local, storageManager: fakeStorageManager(false) }), factory());
  await cleared.open();
  assert.equal(cleared.state.evicted, true);

  const granted = createLibrary(envOn(new IDBFactory(), { local: memoryLocal({ 'otomancer.library-nonempty': '1' }), storageManager: fakeStorageManager(true) }), factory());
  await granted.open();
  assert.equal(granted.state.evicted, false);

  const fresh = createLibrary(envOn(new IDBFactory(), { local: memoryLocal(), storageManager: fakeStorageManager(false) }), factory());
  await fresh.open();
  assert.equal(fresh.state.evicted, false);
});

test('deleting the last entry on purpose is not eviction', async () => {
  const local = memoryLocal();
  const idb = new IDBFactory();
  const lib = createLibrary(envOn(idb, { local }), factory());
  await lib.open();
  const e = await lib.addEntry({ origin: 'saved', patch: patchNamed('a'), provenance: {} });
  await lib.remove(e.id);
  assert.equal(local.data['otomancer.library-nonempty'], '0');
});

test('a write tells other tabs over the channel, and a message from another tab refreshes the rail', async () => {
  const idb = new IDBFactory();
  const posted: unknown[] = [];
  let channelB: ChannelLike | null = null;
  const chA: ChannelLike = { postMessage: (m) => void posted.push(m), onmessage: null, close() {} };
  const chB: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  channelB = chB;
  const a = createLibrary(envOn(idb, { openChannel: () => chA }), factory());
  const b = createLibrary(envOn(idb, { openChannel: () => channelB! }), factory());
  await a.open();
  await b.open();
  const item = await a.addEntry({ origin: 'saved', patch: patchNamed('shared'), provenance: {} });
  assert.equal(posted.length, 1);
  assert.ok(!b.state.items.some((i) => i.id === item.id));
  chB.onmessage!({ data: posted[0] });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(b.state.items.some((i) => i.id === item.id));
});

test('without IndexedDB the Library works in memory for the session and flags the failed write', async () => {
  const lib = createLibrary(envOn(new IDBFactory(), { indexedDB: null }), factory());
  await lib.open();
  const item = await lib.addEntry({ origin: 'saved', patch: patchNamed('mem'), provenance: {} });
  assert.ok(lib.state.items.some((i) => i.id === item.id));
  assert.equal(lib.state.writeFailed, true);
});

test('an entry that could not be stored, and its later label edits, survive a refresh', async () => {
  const idb = new IDBFactory();
  const ch: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const lib = createLibrary(envOn(idb, { openChannel: () => ch }), factory());
  await lib.open();
  const unstorable = { ...patchNamed('Kept'), poison: () => 1 } as unknown as PatchJson;
  const kept = await lib.addEntry({ origin: 'variation', patch: unstorable, provenance: {} });
  await lib.setFavourite(kept.id, true);
  ch.onmessage!({ data: 1 });
  await new Promise((r) => setTimeout(r, 20));
  const found = lib.state.items.find((i) => i.id === kept.id);
  assert.ok(found);
  assert.equal(found.favourite, true);
});

test('another tab starring a factory Patch shows up after a refresh', async () => {
  const idb = new IDBFactory();
  const local = memoryLocal();
  const chB: ChannelLike = { postMessage() {}, onmessage: null, close() {} };
  const a = createLibrary(envOn(idb, { local }), factory());
  const b = createLibrary(envOn(idb, { local, openChannel: () => chB }), factory());
  await a.open();
  await b.open();
  await a.setFavourite('factory:init', true);
  chB.onmessage!({ data: 1 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(b.state.items.find((i) => i.id === 'factory:init')!.favourite, true);
});

test('an edit saved from a sound made from an image keeps its Image reading', async () => {
  const lib = createLibrary(envOn(new IDBFactory()), factory());
  await lib.open();
  const source = await lib.addEntry({ origin: 'variation', patch: patchNamed('Rain'), provenance: { imageReading: 'Rain on glass.' } });
  const saved = await lib.saveEdit(patchNamed('Rain 2'), source.id);
  assert.equal(saved.provenance.imageReading, 'Rain on glass.');
});

test('Clear history removes the thumbnails of Generation records and keeps the sounds, favourites included', async () => {
  const idb = new IDBFactory();
  const lib = createLibrary(envOn(idb), factory());
  await lib.open();
  const fav = await lib.addEntry({ origin: 'variation', patch: patchNamed('fav'), provenance: { imageReading: 'Kept.' } });
  await lib.setFavourite(fav.id, true);
  const record = { id: 'g1', text: '', thumbnail: 'AAAA' };
  await lib.addGeneration(record);
  await lib.clearHistory();
  const db = await openDb(idb);
  assert.deepEqual(await db.getAll('generations'), []);
  assert.equal(lib.state.items.find((i) => i.id === fav.id)!.provenance.imageReading, 'Kept.');
  assert.equal((await lib.backup()).includes('AAAA'), false);
});
