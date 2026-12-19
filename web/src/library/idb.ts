// A thin promise wrapper over IndexedDB, in the spirit of `idb` (no ORM). The database version tracks only the store
// layout and is independent of the Patch `schemaVersion` ([Library v1, Storage](../../../docs/library.md#storage)).

export const DB_NAME = 'llm-synth-library';
/** Bumped only when the set of object stores changes. */
export const DB_VERSION = 1;
export const STORES = ['entries', 'generations'] as const;
export type StoreName = (typeof STORES)[number];

export interface Db {
  getAll<T>(store: StoreName): Promise<T[]>;
  put(store: StoreName, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
  /** Deletes the keys in one transaction. */
  deleteMany(store: StoreName, keys: readonly string[]): Promise<void>;
  close(): void;
}

const request = <T>(req: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });

const done = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });

export async function openDb(factory: IDBFactory, name: string = DB_NAME): Promise<Db> {
  const open = factory.open(name, DB_VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    for (const store of STORES) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store, { keyPath: 'id' });
  };
  const db = await request(open);
  const write = async (store: StoreName, fn: (s: IDBObjectStore) => void) => {
    const tx = db.transaction(store, 'readwrite');
    fn(tx.objectStore(store));
    await done(tx);
  };
  return {
    getAll: <T>(store: StoreName) => request(db.transaction(store, 'readonly').objectStore(store).getAll() as IDBRequest<T[]>),
    put: (store, value) => write(store, (s) => void s.put(value)),
    delete: (store, key) => write(store, (s) => void s.delete(key)),
    clear: (store) => write(store, (s) => void s.clear()),
    deleteMany: (store, keys) => write(store, (s) => keys.forEach((k) => s.delete(k))),
    close: () => db.close(),
  };
}
