// The Plugin's Library storage ([ADR 0004](../../../docs/adr/0004-plugin-library-on-disk.md)): the Library is files in a per-user
// folder, kept by the native side and shared by every instance, so this backend only forwards `LibraryStorage`'s operations over the
// Plugin's bridge and hears of changes made by the other instances.
import type { LibraryRequest, PluginBridge } from '../engine/pluginBridge.ts';
import { FACTORY_FAVOURITES_KEY } from './library.ts';
import type { LocalStore } from './library.ts';
import type { LibraryStorage, OpenStorage } from './storage.ts';

interface Answer {
  readonly items: unknown[];
  readonly damaged: readonly string[];
  readonly value: unknown;
}

export interface PluginLibrary {
  readonly storage: OpenStorage;
  readonly local: LocalStore;
  /** Saves `text` as a file in the user's downloads folder and resolves with its path; the webview cannot download. */
  readonly save: (name: string, text: string) => Promise<string>;
}

/**
 * The Library's environment in the Plugin: the storage, and the `local` store the Library keeps the favourite Factory Patches in,
 * which the Plugin keeps in the Library folder as well (a webview's own storage is not shared between instances). The favourite ones
 * are read before the Library is made, so that it starts with them.
 */
export async function openPluginLibrary(bridge: PluginBridge): Promise<PluginLibrary> {
  let nextId = 1;
  const pending = new Map<number, { resolve: (a: Answer) => void; reject: (e: Error) => void; items: unknown[] }>();
  let changed: (() => void) | null = null;
  let skipped: readonly string[] = [];
  let favourites: string | null = null;

  const request = (message: LibraryRequest): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject, items: [] });
      bridge.send({ t: 'library', id, ...message });
    });

  const readFavourites = async () => {
    try {
      const { value } = await request({ op: 'getFavourites' });
      favourites = Array.isArray(value) ? JSON.stringify(value.filter((id) => typeof id === 'string')) : null;
    } catch {
      favourites = null;
    }
  };

  bridge.onMessage((m) => {
    if (m.t === 'libraryChanged') {
      // The favourite Factory Patches are read again first: the Library reads them when it refreshes.
      void readFavourites().then(() => changed?.());
    } else if (m.t === 'libraryResult') {
      const wait = pending.get(m.id);
      if (!wait) return;
      if (!m.ok) {
        pending.delete(m.id);
        wait.reject(new Error('the Plugin could not serve the Library request'));
        return;
      }
      wait.items.push(...(m.items ?? []));
      if (m.done === false) return;
      pending.delete(m.id);
      wait.resolve({ items: wait.items, damaged: m.damaged ?? [], value: m.value });
    }
  });
  await readFavourites();

  const storage: LibraryStorage = {
    async getAll<T>(store: 'entries' | 'generations') {
      const answer = await request({ op: 'getAll', store });
      if (store === 'entries') skipped = answer.damaged;
      return answer.items as T[];
    },
    put: async (store, value) => void (await request({ op: 'put', store, value })),
    delete: async (store, key) => void (await request({ op: 'delete', store, key })),
    clear: async (store) => void (await request({ op: 'clear', store })),
    deleteMany: async (store, keys) => void (await request({ op: 'deleteMany', store, keys })),
    // The native side tells the others of every write it makes, and never the writer: there is nothing to do here.
    notifyChanged() {},
    onChanged(listener) {
      changed = listener;
    },
    skipped: () => skipped,
    close() {
      changed = null;
    },
  };

  const memory = new Map<string, string>();
  const local: LocalStore = {
    getItem: (key) => (key === FACTORY_FAVOURITES_KEY ? favourites : (memory.get(key) ?? null)),
    setItem(key, value) {
      if (key !== FACTORY_FAVOURITES_KEY) return void memory.set(key, value);
      favourites = value;
      try {
        const ids: unknown = JSON.parse(value);
        if (Array.isArray(ids)) void request({ op: 'putFavourites', value: ids.filter((id): id is string => typeof id === 'string') }).catch(() => undefined);
      } catch {
        // not a list: kept for this session only
      }
    },
  };
  const save = async (name: string, text: string): Promise<string> => {
    const { value } = await request({ op: 'export', name, text });
    if (typeof value !== 'string') throw new Error('the Plugin did not say where it saved the file');
    return value;
  };
  return { storage: async () => storage, local, save };
}
