// The Library: stored entries in IndexedDB merged with the bundled factory Patches ([Library v1](../../../docs/library.md)).
// The app, not the engine, owns it. Everything environmental (IndexedDB, localStorage, the storage manager, the
// cross-tab channel) is injected, so the logic is tested without a browser.
import { definition } from '@llm-synth/schema';
import type { Definition, PatchJson } from '@llm-synth/schema';
import type { FactoryEntry } from '../factory/factory.ts';
import { validatePatch } from '../validation/validate.ts';
import { openDb } from './idb.ts';
import type { Db } from './idb.ts';
import type { LibraryEntry, Provenance, RailItem } from './entry.ts';
import { migratePatch } from './migrate.ts';

export const FACTORY_FAVOURITES_KEY = 'llm-synth.factory-favourites';
export const NONEMPTY_MARKER_KEY = 'llm-synth.library-nonempty';

export interface LocalStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface StorageManagerLike {
  persist(): Promise<boolean>;
  persisted(): Promise<boolean>;
  estimate(): Promise<{ usage?: number; quota?: number }>;
}
export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface LibraryEnvironment {
  /** `null` where IndexedDB is unavailable: the Library then lives in memory for the session. */
  readonly indexedDB: IDBFactory | null;
  readonly local: LocalStore | null;
  readonly storageManager: StorageManagerLike | null;
  readonly openChannel: (() => ChannelLike) | null;
  readonly now?: () => number;
  readonly uuid?: () => string;
}

export interface LibraryState {
  /** Factory Patches and stored entries, unordered; `browse.visibleItems` orders them. */
  readonly items: readonly RailItem[];
  /** The last write failed: the sound is kept in memory and "Export now" is offered. */
  readonly writeFailed: boolean;
  /** At start-up the Library was empty although it had not been, and persistence was not granted. */
  readonly evicted: boolean;
}

export interface StorageStatus {
  readonly persisted: boolean | null;
  readonly usage: number | null;
  readonly quota: number | null;
}

export type ReadResult =
  | { readonly ok: true; readonly patch: PatchJson }
  | { readonly ok: false; readonly reason: 'missing' | 'invalid' | 'newer' };

export interface NewEntry {
  readonly origin: LibraryEntry['origin'];
  readonly patch: PatchJson;
  readonly provenance: Provenance;
  /** The label's name; defaults to the Patch's own. */
  readonly name?: string;
}

export interface Library {
  readonly state: LibraryState;
  subscribe(listener: (state: LibraryState) => void): () => void;
  /** Loads the stored entries (and checks for eviction). Resolves once the rail can be shown. */
  open(): Promise<void>;
  addEntry(entry: NewEntry): Promise<RailItem>;
  /** Saving an edit: a new `saved` entry with the source's Provenance plus "edited from <name>". `sourceId` may be gone or null. */
  saveEdit(patch: PatchJson, sourceId: string | null): Promise<RailItem>;
  rename(id: string, name: string): Promise<void>;
  setFavourite(id: string, favourite: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  /** Clear history: deletes non-favourite `variation` entries and all Generation records. */
  clearHistory(): Promise<void>;
  /** The Patch as it leaves the Library: migrated, validated, and carrying the label's name. */
  read(id: string): ReadResult;
  /** The whole Library as a backup file's content ([Export and import](../../../docs/library.md#export-and-import)). */
  backup(): Promise<string>;
  storageStatus(): Promise<StorageStatus>;
  close(): void;
}

const ORIGINS = new Set(['variation', 'capture', 'imported', 'saved']);
const isEntry = (v: unknown): v is LibraryEntry => {
  if (typeof v !== 'object' || v === null) return false;
  const e = v as Partial<LibraryEntry>;
  return typeof e.id === 'string' && typeof e.createdAt === 'number' && ORIGINS.has(e.origin as string) && typeof e.patch === 'object' && e.patch !== null && typeof e.label?.name === 'string';
};

export function createLibrary(env: LibraryEnvironment, factory: readonly FactoryEntry[], def: Definition = definition): Library {
  const now = env.now ?? (() => Date.now());
  const uuid = env.uuid ?? (() => globalThis.crypto.randomUUID());
  let db: Db | null = null;
  let entries = new Map<string, LibraryEntry>();
  /** Entries whose write failed: kept in memory (and in a backup) until a later refresh finds them stored. */
  const unsaved = new Map<string, LibraryEntry>();
  let factoryFavourites = readFavourites();
  let writeFailed = false;
  let evicted = false;
  let persistAsked = false;
  let channel: ChannelLike | null = null;
  const listeners = new Set<(s: LibraryState) => void>();

  function readFavourites(): Set<string> {
    try {
      const raw = env.local?.getItem(FACTORY_FAVOURITES_KEY);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      const known = new Set(factory.map((f) => f.id));
      // A favourite pointing at a factory Patch a release removed is dropped silently.
      return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && known.has(id)) : []);
    } catch {
      return new Set();
    }
  }
  const saveFavourites = () => {
    try {
      env.local?.setItem(FACTORY_FAVOURITES_KEY, JSON.stringify([...factoryFavourites]));
    } catch {
      // the favourite still applies for this session
    }
  };

  const macroNamesOf = (patch: Record<string, unknown>): string[] =>
    Array.isArray(patch.macros) ? patch.macros.map((m) => (typeof (m as { name?: unknown })?.name === 'string' ? (m as { name: string }).name : '')).filter((n) => n !== '') : [];

  const railOf = (e: LibraryEntry): RailItem => ({
    id: e.id,
    origin: e.origin,
    createdAt: e.createdAt,
    name: e.label.name,
    favourite: e.label.favourite,
    factory: false,
    provenance: e.provenance,
    macroNames: macroNamesOf(e.patch as Record<string, unknown>),
    patch: e.patch,
  });
  const railOfFactory = (f: FactoryEntry): RailItem => ({
    id: f.id,
    origin: 'factory',
    createdAt: 0,
    name: f.patch.name,
    favourite: factoryFavourites.has(f.id),
    factory: true,
    provenance: { ...(f.prompt !== undefined ? { prompt: f.prompt } : {}), ...(f.explanation !== undefined ? { explanation: f.explanation } : {}) },
    macroNames: macroNamesOf(f.patch as unknown as Record<string, unknown>),
    patch: f.patch as unknown as Record<string, unknown>,
  });

  const snapshot = (): LibraryState => ({
    items: [...factory.map(railOfFactory), ...[...entries.values()].map(railOf)],
    writeFailed,
    evicted,
  });
  let state = snapshot();
  const publish = () => {
    state = snapshot();
    for (const l of listeners) l(state);
  };

  const markNonEmpty = () => {
    try {
      env.local?.setItem(NONEMPTY_MARKER_KEY, entries.size > 0 ? '1' : '0');
    } catch {
      // no marker, no eviction message
    }
  };

  async function refresh() {
    if (db) {
      const stored = (await db.getAll<unknown>('entries')).filter(isEntry);
      const next = new Map(stored.map((e) => [e.id, e]));
      // What could not be written stays in memory, and wins over the stored copy, until a write of it succeeds.
      for (const [id, e] of unsaved) next.set(id, e);
      entries = next;
      factoryFavourites = readFavourites(); // another tab may have starred a factory Patch
    }
    markNonEmpty();
    publish();
  }

  const notifyOtherTabs = () => {
    try {
      channel?.postMessage({ type: 'library-changed' });
    } catch {
      // other tabs just refresh later
    }
  };

  /** Runs a write; a failure keeps the sound in memory and raises the banner instead of throwing. */
  async function write(fn: (db: Db) => Promise<void>): Promise<boolean> {
    try {
      if (!db) throw new Error('the Library has no storage');
      await fn(db);
      if (writeFailed) writeFailed = false;
      notifyOtherTabs();
      return true;
    } catch {
      writeFailed = true;
      return false;
    }
  }

  /** Makes `entry` the current version of its id, shows it, and stores it; a failed write keeps it in memory. */
  async function commit(entry: LibraryEntry) {
    entries = new Map(entries).set(entry.id, entry);
    publish();
    if (await write((d) => d.put('entries', entry))) unsaved.delete(entry.id);
    else unsaved.set(entry.id, entry);
    publish();
  }

  /** `navigator.storage.persist()`, asked once, on the first stored entry. */
  function askPersistence() {
    if (persistAsked || !env.storageManager) return;
    persistAsked = true;
    void env.storageManager.persist().catch(() => false);
  }

  const lookup = (id: string): RailItem | undefined => state.items.find((i) => i.id === id);

  const library: Library = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async open() {
      let wasNonEmpty = false;
      try {
        wasNonEmpty = env.local?.getItem(NONEMPTY_MARKER_KEY) === '1';
      } catch {
        // no marker
      }
      try {
        if (env.indexedDB) db = await openDb(env.indexedDB);
      } catch {
        db = null;
        writeFailed = true;
      }
      if (db) {
        try {
          await refresh();
        } catch {
          writeFailed = true;
        }
      }
      if (db && entries.size === 0 && wasNonEmpty) {
        let persisted = false;
        try {
          persisted = (await env.storageManager?.persisted()) ?? false;
        } catch {
          // unknown counts as not granted
        }
        evicted = !persisted;
      }
      markNonEmpty();
      publish();
      if (env.openChannel) {
        try {
          channel = env.openChannel();
          channel.onmessage = () => void refresh().catch(() => undefined);
        } catch {
          channel = null;
        }
      }
    },
    async addEntry(input) {
      const entry: LibraryEntry = {
        id: uuid(),
        createdAt: now(),
        origin: input.origin,
        patch: input.patch as unknown as Record<string, unknown>,
        provenance: input.provenance,
        label: { name: input.name ?? input.patch.name, favourite: false },
      };
      askPersistence();
      await commit(entry);
      markNonEmpty();
      return railOf(entry);
    },
    async saveEdit(patch, sourceId) {
      const source = sourceId === null ? undefined : lookup(sourceId);
      const provenance: Provenance = {
        ...(source?.provenance ?? {}),
        ...(source ? { editedFrom: source.name, links: { ...(source.provenance.links ?? {}), source: source.id } } : {}),
      };
      return library.addEntry({ origin: 'saved', patch, provenance });
    },
    async rename(id, name) {
      const trimmed = name.trim();
      const entry = entries.get(id);
      if (!entry || trimmed === '' || trimmed === entry.label.name) return;
      await commit({ ...entry, label: { ...entry.label, name: trimmed } });
    },
    async setFavourite(id, favourite) {
      if (factory.some((f) => f.id === id)) {
        if (favourite === factoryFavourites.has(id)) return;
        if (favourite) factoryFavourites.add(id);
        else factoryFavourites.delete(id);
        saveFavourites();
        notifyOtherTabs();
        publish();
        return;
      }
      const entry = entries.get(id);
      if (!entry || entry.label.favourite === favourite) return;
      await commit({ ...entry, label: { ...entry.label, favourite } });
    },
    async remove(id) {
      if (!entries.has(id)) return; // factory Patches cannot be deleted
      entries = new Map(entries);
      entries.delete(id);
      unsaved.delete(id);
      publish();
      await write((d) => d.delete('entries', id));
      markNonEmpty();
      publish();
    },
    async clearHistory() {
      const doomed = [...entries.values()].filter((e) => e.origin === 'variation' && !e.label.favourite).map((e) => e.id);
      entries = new Map([...entries].filter(([id]) => !doomed.includes(id)));
      for (const id of doomed) unsaved.delete(id);
      publish();
      await write(async (d) => {
        await d.deleteMany('entries', doomed);
        await d.clear('generations');
      });
      markNonEmpty();
      publish();
    },
    read(id) {
      const item = lookup(id);
      if (!item) return { ok: false, reason: 'missing' };
      const migrated = migratePatch(item.patch);
      if (!migrated.ok) return { ok: false, reason: migrated.reason };
      // The label's name goes into the outgoing copy; the stored patch.name keeps the original.
      const validated = validatePatch(def, { ...migrated.patch, name: item.name }, 'import');
      return validated.ok ? { ok: true, patch: validated.patch } : { ok: false, reason: 'invalid' };
    },
    async backup() {
      let generations: unknown[] = [];
      try {
        generations = db ? await db.getAll<unknown>('generations') : [];
      } catch {
        // records are an archive; the entries matter most
      }
      return JSON.stringify({
        format: 'llm-synth-library',
        version: 1,
        exportedAt: new Date(now()).toISOString(),
        entries: [...entries.values()],
        generations,
        favourites: [...factoryFavourites],
      });
    },
    async storageStatus() {
      const m = env.storageManager;
      if (!m) return { persisted: null, usage: null, quota: null };
      const [persisted, estimate] = await Promise.all([m.persisted().catch(() => null), m.estimate().catch(() => ({}) as { usage?: number; quota?: number })]);
      return { persisted, usage: estimate.usage ?? null, quota: estimate.quota ?? null };
    },
    close() {
      channel?.close();
      channel = null;
      db?.close();
      db = null;
    },
  };
  return library;
}

