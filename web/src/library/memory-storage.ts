// An in-memory `LibraryStorage`. Every storage opened from one backend shares the data and hears the others' changes,
// like two tabs of one browser.
import type { LibraryStorage, OpenStorage, StoreName } from './storage.ts';
import { STORES } from './storage.ts';

export function createMemoryBackend(): { open: OpenStorage } {
  const data = new Map<StoreName, Map<string, { id: string }>>(STORES.map((s) => [s, new Map()]));
  const holders = new Set<{ listener: (() => void) | null }>();
  const open: OpenStorage = async () => {
    const holder: { listener: (() => void) | null } = { listener: null };
    holders.add(holder);
    const store = (name: StoreName) => data.get(name)!;
    const storage: LibraryStorage = {
      getAll: async <T>(name: StoreName) => [...store(name).values()].map((v) => structuredClone(v) as T),
      put: async (name, value) => void store(name).set((value as { id: string }).id, structuredClone(value as { id: string })),
      delete: async (name, key) => void store(name).delete(key),
      clear: async (name) => store(name).clear(),
      deleteMany: async (name, keys) => keys.forEach((k) => store(name).delete(k)),
      notifyChanged() {
        for (const other of holders) if (other !== holder) queueMicrotask(() => holders.has(other) && other.listener?.());
      },
      onChanged: (listener) => void (holder.listener = listener),
      close: () => void holders.delete(holder),
    };
    return storage;
  };
  return { open };
}
