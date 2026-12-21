// The provider keys in the Plugin ([Privacy, Plugin](../../../docs/privacy.md)): the native side holds them in the OS keychain, or in a file
// only the user can read where there is no keychain, and this is the page's view of them. It stands where the web app has `localStorage`:
// a `KeyStorage` for the key store, which reads the keys object once, before the page starts, and hands it back whole whenever it changes.
// The page's own storage never holds a key. A key not to be remembered goes to `memoryKeyStorage` instead and is gone with the window.
import { KEYS_KEY } from '../keys/keyStore.ts';
import type { KeyStorage } from '../keys/keyStore.ts';
import type { PluginBridge } from './pluginBridge.ts';

export type KeysWhere = 'keychain' | 'file';

export interface PluginKeys {
  /** The remembered keys, as the key store's `local` storage. */
  readonly storage: KeyStorage;
  /** What last took the keys: the keychain or the file; null before anything was saved in this window. */
  where(): KeysWhere | null;
  /** The instance could not read the keys (a damaged or unreadable file): the page starts with none, and `put` would replace what is there. */
  readonly readFailed: boolean;
  /** Calls `listener` when the instance could not save or forget the keys: they work until the window closes. */
  onFailure(listener: () => void): () => void;
  /** Calls `listener` when the place that holds the keys is known or changes (the keychain, or the file). */
  onWhere(listener: (where: KeysWhere) => void): () => void;
}

/** A storage in memory, for a key that is not to be remembered: it lives as long as the page. */
export function memoryKeyStorage(): KeyStorage {
  const held = new Map<string, string>();
  return { getItem: (key) => held.get(key) ?? null, setItem: (key, value) => void held.set(key, value), removeItem: (key) => void held.delete(key) };
}

/** Asks the instance for the keys (the window just opened) and resolves with them, ready to be the key store's storage. */
export function openPluginKeys(bridge: PluginBridge): Promise<PluginKeys> {
  let nextId = 1;
  let text: string | null = null;
  let where: KeysWhere | null = null;
  const pending = new Map<number, (ok: boolean, value: string | null, at: string) => void>();
  const failed = new Set<() => void>();
  const placed = new Set<(where: KeysWhere) => void>();

  bridge.onMessage((m) => {
    if (m.t !== 'keysResult') return;
    const answer = pending.get(m.id);
    pending.delete(m.id);
    answer?.(m.ok, m.value, m.where);
  });
  const ask = (request: { op: 'get' | 'delete' } | { op: 'put'; value: string }, answer: (ok: boolean, value: string | null, at: string) => void) => {
    const id = nextId++;
    pending.set(id, answer);
    bridge.send({ t: 'keys', id, ...request });
  };
  const afterWrite = (ok: boolean, _value: string | null, at: string) => {
    if (ok && (at === 'keychain' || at === 'file')) {
      where = at;
      for (const l of [...placed]) l(at);
    }
    if (!ok) for (const l of [...failed]) l();
  };

  return new Promise((resolve) => {
    ask({ op: 'get' }, (ok, value, at) => {
      if (ok) {
        text = value;
        if (at === 'keychain' || at === 'file') where = at;
      }
      resolve({
        storage: {
          getItem: (key) => (key === KEYS_KEY ? text : null),
          setItem(key, value) {
            if (key !== KEYS_KEY) return;
            text = value; // in force at once, whatever the instance answers
            ask({ op: 'put', value }, afterWrite);
          },
          removeItem(key) {
            if (key !== KEYS_KEY) return;
            text = null;
            ask({ op: 'delete' }, afterWrite);
          },
        },
        where: () => where,
        readFailed: !ok,
        onFailure(listener) {
          failed.add(listener);
          return () => failed.delete(listener);
        },
        onWhere(listener) {
          placed.add(listener);
          return () => placed.delete(listener);
        },
      });
    });
  });
}
