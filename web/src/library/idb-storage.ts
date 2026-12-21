// The IndexedDB `LibraryStorage` of the web app: the promise wrapper plus a `BroadcastChannel` that tells the other tabs.
import { openDb } from './idb.ts';
import type { LibraryStorage } from './storage.ts';

export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

/** Opens the database; `openChannel` is `null` where there is no cross-tab channel. */
export async function indexedDbStorage(factory: IDBFactory, openChannel: (() => ChannelLike) | null): Promise<LibraryStorage> {
  const db = await openDb(factory);
  let channel: ChannelLike | null = null;
  let closed = false;
  const ensureChannel = () => {
    if (channel || closed) return channel;
    try {
      channel = openChannel?.() ?? null;
    } catch {
      channel = null; // other tabs just refresh later
    }
    return channel;
  };
  return {
    getAll: (store) => db.getAll(store),
    put: (store, value) => db.put(store, value),
    delete: (store, key) => db.delete(store, key),
    clear: (store) => db.clear(store),
    deleteMany: (store, keys) => db.deleteMany(store, keys),
    notifyChanged() {
      try {
        ensureChannel()?.postMessage({ type: 'library-changed' });
      } catch {
        // other tabs just refresh later
      }
    },
    onChanged(listener) {
      const ch = ensureChannel();
      if (ch) ch.onmessage = listener ? () => listener() : null;
    },
    close() {
      closed = true;
      channel?.close();
      channel = null;
      db.close();
    },
  };
}
