// The Library's storage seam ([Library v1, Storage](../../../docs/library.md#storage)): the `library` module depends on this
// interface only. IndexedDB (`idb-storage.ts`) backs the web app, an in-memory backend (`memory-storage.ts`) backs unit tests,
// and the Plugin's file backend ([ADR 0004](../../../docs/adr/0004-plugin-library-on-disk.md), `plugin-storage.ts`) reaches the Library folder through the Plugin's bridge.

export const STORES = ['entries', 'generations'] as const;
export type StoreName = (typeof STORES)[number];

export interface LibraryStorage {
  getAll<T>(store: StoreName): Promise<T[]>;
  put(store: StoreName, value: unknown): Promise<void>;
  delete(store: StoreName, key: string): Promise<void>;
  clear(store: StoreName): Promise<void>;
  /** Deletes the keys in one transaction. */
  deleteMany(store: StoreName, keys: readonly string[]): Promise<void>;
  /** Tells the other holders of this storage (other tabs, later other Plugin instances) that it changed. Best effort: never throws. */
  notifyChanged(): void;
  /** Calls `listener` when another holder changed the storage; not for this holder's own writes. Replaces any earlier listener. */
  onChanged(listener: (() => void) | null): void;
  /** Names of the stored items the last `getAll` could not read and left out (a damaged file). Only a backend made of files has any. */
  skipped?(): readonly string[];
  close(): void;
}

/** Opens the storage; rejects when it is unavailable (the Library then lives in memory for the session). */
export type OpenStorage = () => Promise<LibraryStorage>;
