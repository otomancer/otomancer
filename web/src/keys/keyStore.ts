// The `keys` object (docs/privacy.md, Key storage): provider keys in their own versioned object, separate from the
// Settings object and from the Library. A key is in `localStorage` ("Remember on this device", the default) or in
// `sessionStorage`. Key values leave this module only through `get`, for the adapters; the observable state carries
// the last 4 characters. Nothing here is ever exported, shared or logged.

export interface KeyStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const KEYS_KEY = 'llm-synth.keys';
export const KEYS_VERSION = 1;

export interface KeyEntry {
  readonly last4: string;
  readonly remember: boolean;
}
export interface KeyState {
  readonly entries: Readonly<Record<string, KeyEntry>>;
}
export interface StorageEventLike {
  key: string | null;
  storageArea: unknown;
}

export interface KeyStore {
  readonly state: KeyState;
  /** The key value, for the adapter that sends it; null when there is none. */
  get(id: string): string | null;
  set(id: string, key: string, options?: { remember?: boolean }): void;
  forget(id: string): void;
  forgetAll(): void;
  subscribe(listener: (state: KeyState) => void): () => void;
  /** To be called for the window's `storage` event, so several tabs agree. */
  handleStorageEvent(event: StorageEventLike): void;
}

/** The last 4 characters shown next to a saved key; a key of 4 characters or fewer shows none, so it is never revealed whole. */
const last4Of = (key: string): string => (key.length > 4 ? key.slice(-4) : '');

type Keys = Record<string, string>;

/** The keys in a storage; `newer` is true when a later version wrote there (it is then left alone). */
function read(storage: KeyStorage | null): { keys: Keys; newer: boolean } {
  const none = { keys: {}, newer: false };
  if (storage === null) return none;
  try {
    const raw = storage.getItem(KEYS_KEY);
    if (raw === null) return none;
    const parsed = JSON.parse(raw) as { version?: unknown; keys?: unknown } | null;
    if (parsed === null || typeof parsed !== 'object') return none;
    if (typeof parsed.version === 'number' && parsed.version > KEYS_VERSION) return { keys: {}, newer: true };
    const keys: Keys = {};
    if (parsed.keys !== null && typeof parsed.keys === 'object') {
      for (const [id, value] of Object.entries(parsed.keys)) if (typeof value === 'string' && value !== '') keys[id] = value;
    }
    return { keys, newer: false };
  } catch {
    return none;
  }
}

export function createKeyStore(env: { local: KeyStorage | null; session: KeyStorage | null }): KeyStore {
  // What is held in memory is what the user sees working, even when a storage refuses the write.
  const held: { local: Keys; session: Keys } = { local: {}, session: {} };
  const newer = { local: false, session: false };
  const listeners = new Set<(s: KeyState) => void>();
  let state: KeyState = { entries: {} };

  function load() {
    for (const area of ['local', 'session'] as const) {
      const r = read(env[area]);
      held[area] = r.keys;
      newer[area] = r.newer;
    }
  }
  function derive(): KeyState {
    const entries: Record<string, KeyEntry> = {};
    for (const [id, key] of Object.entries(held.session)) entries[id] = { last4: last4Of(key), remember: false };
    for (const [id, key] of Object.entries(held.local)) entries[id] = { last4: last4Of(key), remember: true };
    return { entries };
  }
  function publish() {
    state = derive();
    for (const l of listeners) l(state);
  }
  function write(area: 'local' | 'session') {
    const storage = env[area];
    if (storage === null || newer[area]) return;
    try {
      if (Object.keys(held[area]).length === 0) storage.removeItem(KEYS_KEY);
      else storage.setItem(KEYS_KEY, JSON.stringify({ version: KEYS_VERSION, keys: held[area] }));
    } catch {
      // Storage may be blocked or full; the key still works until the tab closes.
    }
  }

  load();
  state = derive();

  return {
    get state() {
      return state;
    },
    get: (id) => held.local[id] ?? held.session[id] ?? null,
    set(id, key, options) {
      const value = key.trim();
      if (value === '') return;
      const remember = options?.remember ?? true;
      const [into, other] = remember ? (['local', 'session'] as const) : (['session', 'local'] as const);
      held[into] = { ...held[into], [id]: value };
      const { [id]: _dropped, ...rest } = held[other];
      held[other] = rest;
      write(into);
      write(other);
      publish();
    },
    forget(id) {
      for (const area of ['local', 'session'] as const) {
        const { [id]: _dropped, ...rest } = held[area];
        held[area] = rest;
        write(area);
      }
      publish();
    },
    forgetAll() {
      held.local = {};
      held.session = {};
      write('local');
      write('session');
      publish();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    handleStorageEvent(event) {
      if (event.key !== null && event.key !== KEYS_KEY) return;
      const area = event.storageArea === env.local ? 'local' : event.storageArea === env.session ? 'session' : null;
      if (area === null) return;
      const r = read(env[area]);
      held[area] = r.keys;
      newer[area] = r.newer;
      publish();
    },
  };
}
