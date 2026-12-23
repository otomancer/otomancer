import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { PatchJson } from '@otomancer/schema';
import { createLibrary, FACTORY_FAVOURITES_KEY } from '../src/library/library.ts';
import { openPluginLibrary } from '../src/library/plugin-storage.ts';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import type { InstanceMessage, PluginBridge, UiMessage } from '../src/engine/pluginBridge.ts';

const patchNamed = (name: string): PatchJson => ({ ...structuredClone(loadInit().patch), name });
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * The Plugin's side of the Library as the C++ tests define it (plugin/tests/window_test.cpp): files in one folder shared by every
 * instance. Each `connect()` is one instance's window; a write by one tells the others, never itself.
 */
function disk() {
  const files = { entries: new Map<string, unknown>(), generations: new Map<string, unknown>() };
  const damaged: string[] = [];
  let favourites: unknown = null;
  const setFavourites = (v: unknown) => void (favourites = v);
  const windows = new Set<(m: InstanceMessage) => void>();
  const requests: UiMessage[] = [];
  const saved: [string, string][] = [];
  let failing = false;
  let chunkOf = 2;
  function connect(): PluginBridge {
    let listener: ((m: InstanceMessage) => void) | null = null;
    const deliver = (m: InstanceMessage) => queueMicrotask(() => listener?.(m));
    const tellOthers = () => windows.forEach((w) => w !== deliver && w({ t: 'libraryChanged' }));
    windows.add(deliver);
    return {
      send(message) {
        requests.push(message);
        if (message.t !== 'library') return;
        const { id, op } = message;
        const store = 'store' in message ? files[message.store] : undefined;
        if (failing) return deliver({ t: 'libraryResult', id, ok: false });
        if (op === 'getAll' && store) {
          const items = [...store.values()];
          for (let i = 0; i < Math.max(items.length, 1); i += chunkOf) {
            const last = i + chunkOf >= items.length;
            deliver({ t: 'libraryResult', id, ok: true, done: last, items: items.slice(i, i + chunkOf), ...(last ? { damaged } : {}) });
          }
        } else if (op === 'put' && store) {
          store.set((message.value as { id: string }).id, structuredClone(message.value));
          deliver({ t: 'libraryResult', id, ok: true });
          tellOthers();
        } else if (op === 'delete' && store) {
          store.delete(message.key);
          deliver({ t: 'libraryResult', id, ok: true });
          tellOthers();
        } else if (op === 'deleteMany' && store) {
          message.keys.forEach((k) => store.delete(k));
          deliver({ t: 'libraryResult', id, ok: true });
          tellOthers();
        } else if (op === 'clear' && store) {
          store.clear();
          deliver({ t: 'libraryResult', id, ok: true });
          tellOthers();
        } else if (op === 'export') {
          saved.push([message.name, message.text]);
          deliver({ t: 'libraryResult', id, ok: true, value: `/home/me/Downloads/${message.name}` });
        } else if (op === 'getFavourites') {
          deliver({ t: 'libraryResult', id, ok: true, value: favourites });
        } else if (op === 'putFavourites') {
          favourites = message.value;
          deliver({ t: 'libraryResult', id, ok: true });
          tellOthers();
        }
      },
      onMessage(l) {
        listener = l;
        return () => void (listener = null);
      },
    };
  }
  return {
    connect,
    files,
    damaged,
    saved,
    requests,
    setFavourites,
    setFailing: (v: boolean) => void (failing = v),
    setChunk: (n: number) => void (chunkOf = n),
    drop: () => windows.clear(),
  };
}

async function instance(d: ReturnType<typeof disk>) {
  const bridge = d.connect();
  const { storage, local } = await openPluginLibrary(bridge);
  const library = createLibrary({ storage, local, storageManager: null }, loadFactory());
  await library.open();
  return { library, local };
}

test('an entry saved in one instance shows at once in another, and loads as in the web app', async () => {
  const d = disk();
  const a = await instance(d);
  const b = await instance(d);
  const saved = await a.library.addEntry({ origin: 'variation', patch: patchNamed('Glass'), provenance: { prompt: 'a glassy pad' } });
  await settle();
  const seen = b.library.state.items.find((i) => i.id === saved.id);
  assert.equal(seen?.name, 'Glass');
  assert.deepEqual(seen?.provenance, { prompt: 'a glassy pad' });
  const read = b.library.read(saved.id);
  assert.ok(read.ok && read.patch.name === 'Glass');
  await a.library.rename(saved.id, 'Window');
  await settle();
  assert.equal(b.library.state.items.find((i) => i.id === saved.id)?.name, 'Window');
  await a.library.remove(saved.id);
  await settle();
  assert.equal(b.library.state.items.find((i) => i.id === saved.id), undefined);
});

test('a Library larger than one chunk arrives whole', async () => {
  const d = disk();
  const a = await instance(d);
  for (let i = 0; i < 5; i++) await a.library.addEntry({ origin: 'variation', patch: patchNamed(`P${i}`), provenance: {} });
  const b = await instance(d);
  assert.equal(b.library.state.items.filter((i) => !i.factory).length, 5);
});

test('a Library export from the web app imports into the Plugin and back', async () => {
  const web = createLibrary({ storage: null, local: null, storageManager: null }, loadFactory());
  await web.open();
  await web.addEntry({ origin: 'variation', patch: patchNamed('FromWeb'), provenance: { prompt: 'moon' } });
  const d = disk();
  const plugin = await instance(d);
  const summary = await plugin.library.importText(await web.backup());
  assert.equal(summary.imported, 1);
  assert.ok([...d.files.entries.values()].some((e) => (e as { label: { name: string } }).label.name === 'FromWeb'));
  const again = createLibrary({ storage: null, local: null, storageManager: null }, loadFactory());
  await again.open();
  const back = await again.importText(await plugin.library.backup());
  assert.equal(back.imported, 1);
  assert.ok(again.state.items.some((i) => i.name === 'FromWeb' && i.provenance.prompt === 'moon'));
});

test('a damaged file is reported and the rest of the Library still loads', async () => {
  const d = disk();
  const a = await instance(d);
  await a.library.addEntry({ origin: 'variation', patch: patchNamed('Fine'), provenance: {} });
  d.damaged.push('broken.json');
  d.files.entries.set('shapeless', { id: 'shapeless' }); // JSON, but not a Library entry
  const b = await instance(d);
  assert.ok(b.library.state.items.some((i) => i.name === 'Fine'));
  assert.deepEqual([...b.library.state.skipped].sort(), ['broken.json', 'shapeless']);
  assert.equal(b.library.state.writeFailed, false);
});

test('a Library with nothing damaged reports nothing, in the web app too', async () => {
  const web = createLibrary({ storage: null, local: null, storageManager: null }, loadFactory());
  await web.open();
  assert.deepEqual(web.state.skipped, []);
});

test('a request the Plugin cannot serve raises the write banner and keeps the sound', async () => {
  const d = disk();
  const a = await instance(d);
  d.setFailing(true);
  const item = await a.library.addEntry({ origin: 'variation', patch: patchNamed('Kept'), provenance: {} });
  assert.equal(a.library.state.writeFailed, true);
  assert.ok(a.library.state.items.some((i) => i.id === item.id));
});

test('factory favourites are shared too, and the Library opens with them', async () => {
  const d = disk();
  const a = await instance(d);
  await a.library.setFavourite('factory:init', true);
  await settle();
  const b = await instance(d);
  assert.equal(b.library.state.items.find((i) => i.id === 'factory:init')?.favourite, true);
  await b.library.setFavourite('factory:init', false);
  await settle();
  assert.equal(a.library.state.items.find((i) => i.id === 'factory:init')?.favourite, false);
  assert.equal(a.local.getItem(FACTORY_FAVOURITES_KEY), '[]');
});

test('a favourites file that is not a list means none', async () => {
  const d = disk();
  d.setFavourites({ x: 1 });
  const b = await instance(d);
  assert.equal(b.library.state.items.some((i) => i.favourite), false);
});

test('an export is saved by the Plugin, which says where', async () => {
  const d = disk();
  const { save } = await openPluginLibrary(d.connect());
  assert.equal(await save('otomancer-library.json', '{}'), '/home/me/Downloads/otomancer-library.json');
  assert.deepEqual(d.saved, [['otomancer-library.json', '{}']]);
  d.setFailing(true);
  await assert.rejects(save('x.json', '{}'));
});

test('the Image reading and a record with a thumbnail go through the Plugin\'s files, shared, backed up and cleared', async () => {
  const d = disk();
  const a = await instance(d);
  const b = await instance(d);
  const thumbnail = '/9j/'.padEnd(20_000, 'A'); // about the size of a real one
  const saved = await a.library.addEntry({ origin: 'variation', patch: patchNamed('Rain'), provenance: { imageReading: 'Rain on glass.' } });
  const record = { id: 'g1', text: '', thumbnail, variations: [] };
  await a.library.addGeneration(record);
  await settle();
  assert.equal(b.library.state.items.find((i) => i.id === saved.id)?.provenance.imageReading, 'Rain on glass.');
  assert.equal((d.files.generations.get('g1') as { thumbnail: string }).thumbnail, thumbnail);
  assert.ok((await b.library.backup()).includes(thumbnail));
  await b.library.clearHistory();
  assert.equal(d.files.generations.size, 0);
});
