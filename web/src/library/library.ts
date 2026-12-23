// The Library: stored entries from a storage backend merged with the bundled factory Patches ([Library v1](../../../docs/library.md)).
// The app, not the engine, owns it. Everything environmental (the storage backend, localStorage, the storage manager) is injected, so the logic is tested without a browser.
import { definition } from '@otomancer/schema';
import type { Definition, PatchJson } from '@otomancer/schema';
import type { FactoryEntry } from '../factory/factory.ts';
import { validatePatch } from '../validation/validate.ts';
import type { LibraryStorage, OpenStorage } from './storage.ts';
import type { LibraryEntry, Provenance, RailItem } from './entry.ts';
import { migratePatch } from './migrate.ts';
import { contentHash } from './hash.ts';
import { REASONS, checkPatch, parseTransfer, textProvenance } from './transfer.ts';

/** A 256 px JPEG thumbnail is 10-20 KB; this is its base64 length with generous headroom. */
const MAX_THUMBNAIL_CHARS = 100_000;

export const FACTORY_FAVOURITES_KEY = 'otomancer.factory-favourites';
export const NONEMPTY_MARKER_KEY = 'otomancer.library-nonempty';

export interface LocalStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export interface StorageManagerLike {
  persist(): Promise<boolean>;
  persisted(): Promise<boolean>;
  estimate(): Promise<{ usage?: number; quota?: number }>;
}

export interface LibraryEnvironment {
  /** `null` where there is no storage (IndexedDB unavailable): the Library then lives in memory for the session. */
  readonly storage: OpenStorage | null;
  readonly local: LocalStore | null;
  readonly storageManager: StorageManagerLike | null;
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
  /** Stored items that could not be read and were left out (a damaged Library file in the Plugin), by name. */
  readonly skipped: readonly string[];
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

/** What an import did: "N imported, M already present, K rejected" with the reasons. */
export interface ImportSummary {
  readonly imported: number;
  readonly alreadyPresent: number;
  readonly rejected: readonly { readonly name: string; readonly reason: string }[];
  /** The entry to select: the one a single Patch created, or the existing one with the same content hash. */
  readonly selectedId: string | null;
}

export interface Library {
  readonly state: LibraryState;
  subscribe(listener: (state: LibraryState) => void): () => void;
  /** Loads the stored entries (and checks for eviction). Resolves once the rail can be shown. */
  open(): Promise<void>;
  addEntry(entry: NewEntry): Promise<RailItem>;
  /** Stores a Generation record (an archive of usage, cost and failures; entries never depend on it). A failed write raises the banner. */
  addGeneration(record: { readonly id: string }): Promise<void>;
  /** Saving an edit: a new `saved` entry with the source's Provenance plus "edited from <name>". `sourceId` may be gone or null. */
  saveEdit(patch: PatchJson, sourceId: string | null): Promise<RailItem>;
  rename(id: string, name: string): Promise<void>;
  setFavourite(id: string, favourite: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  /** Clear history: deletes non-favourite `variation` entries and all Generation records. */
  clearHistory(): Promise<void>;
  /** Shows the factory Patches in another UI language: the same Patches with other texts, so favourites stay. */
  setFactory(localized: readonly FactoryEntry[]): void;
  /** The Patch as it leaves the Library: migrated, validated, and carrying the label's name. */
  read(id: string): ReadResult;
  /** Imports a file's text, whichever of the three shapes it is ([Export and import](../../../docs/library.md#export-and-import)). */
  importText(text: string, name?: string): Promise<ImportSummary>;
  /** A Patch that already passed `validation` (a share link): a new `imported` entry, or the existing one with the same content hash. */
  importPatch(patch: PatchJson, provenance?: Provenance): Promise<ImportSummary>;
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

export function createLibrary(env: LibraryEnvironment, initialFactory: readonly FactoryEntry[], def: Definition = definition): Library {
  const now = env.now ?? (() => Date.now());
  const uuid = env.uuid ?? (() => globalThis.crypto.randomUUID());
  /** The factory Patches with their texts in the UI language; `setFactory` swaps them when the language changes. */
  let factory = initialFactory;
  let db: LibraryStorage | null = null;
  let entries = new Map<string, LibraryEntry>();
  /** Entries whose write failed: kept in memory (and in a backup) until a later refresh finds them stored. */
  const unsaved = new Map<string, LibraryEntry>();
  let factoryFavourites = readFavourites();
  let writeFailed = false;
  let evicted = false;
  let skipped: readonly string[] = [];
  let persistAsked = false;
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
    skipped,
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

  // One refresh at a time: a notice that arrives while one runs makes it run once more when it ends, so that an older answer
  // never replaces a newer one (the Plugin's round trip to the folder is slow enough for notices to overlap).
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  function refresh(): Promise<void> {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      try {
        do {
          refreshAgain = false;
          await refreshOnce();
        } while (refreshAgain);
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  async function refreshOnce() {
    if (db) {
      const all = await db.getAll<unknown>('entries');
      const stored = all.filter(isEntry);
      // Only a backend of files has items that can be damaged; a file that is JSON but no entry is skipped the same way.
      skipped = db.skipped ? [...db.skipped(), ...all.filter((v) => !isEntry(v)).map((v) => String((v as { id?: unknown } | null)?.id ?? '?'))] : [];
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
    db?.notifyChanged();
  };

  /** Runs a write; a failure keeps the sound in memory and raises the banner instead of throwing. */
  async function write(fn: (db: LibraryStorage) => Promise<void>): Promise<boolean> {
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

  const summary = (imported: number, alreadyPresent: number, rejected: { name: string; reason: string }[], selectedId: string | null): ImportSummary => ({ imported, alreadyPresent, rejected, selectedId });

  // Patches are immutable, so an item's hash is computed once.
  const hashes = new WeakMap<object, Promise<string | null>>();
  const hashOf = (item: RailItem): Promise<string | null> => {
    let h = hashes.get(item.patch);
    if (!h) hashes.set(item.patch, (h = contentHash(item.patch)));
    return h;
  };

  /** A restored record keeps its thumbnail only if it is plausible base64 of a thumbnail's size; anything else is dropped, the record stays. */
  function withSafeThumbnail(g: unknown): unknown {
    if (typeof g !== 'object' || g === null || !('thumbnail' in g)) return g;
    const { thumbnail, ...rest } = g as Record<string, unknown>;
    return typeof thumbnail === 'string' && thumbnail.length <= MAX_THUMBNAIL_CHARS && /^[A-Za-z0-9+/]*={0,2}$/.test(thumbnail) ? g : rest;
  }

  /** Backup merge: an entry or record whose id exists is skipped; every Patch is checked with the import rules. */
  async function importBackup(rawEntries: readonly unknown[], generations: readonly unknown[], favourites: readonly string[]): Promise<ImportSummary> {
    let imported = 0;
    let present = 0;
    const rejected: { name: string; reason: string }[] = [];
    for (const raw of rawEntries) {
      const e = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const label = (typeof e.label === 'object' && e.label !== null ? e.label : {}) as Record<string, unknown>;
      const name = typeof label.name === 'string' && label.name !== '' ? label.name : typeof e.id === 'string' ? e.id : '(unnamed entry)';
      if (!isEntry(raw) || raw.id === '' || raw.id.startsWith('factory:')) {
        rejected.push({ name, reason: REASONS.notEntry });
        continue;
      }
      if (entries.has(raw.id)) {
        present++;
        continue;
      }
      const checked = checkPatch(raw.patch, def);
      if (!checked.ok) {
        rejected.push({ name, reason: checked.reason });
        continue;
      }
      const provenance: Provenance = {
        ...textProvenance(raw.provenance),
        ...(typeof raw.provenance === 'object' && raw.provenance !== null && typeof (raw.provenance as Provenance).links === 'object' ? { links: (raw.provenance as Provenance).links } : {}),
      };
      // Only the known fields are kept. The stored Patch stays at its own `schemaVersion`; one already at the current
      // version is stored as validated, so out-of-range values are clamped on the way in.
      const stored = (raw.patch as { schemaVersion?: unknown }).schemaVersion === def.schemaVersion ? (checked.patch as unknown as Record<string, unknown>) : raw.patch;
      await commit({ id: raw.id, createdAt: raw.createdAt, origin: raw.origin, patch: stored, provenance, label: { name: raw.label.name, favourite: raw.label.favourite === true } });
      imported++;
    }
    if (imported > 0) askPersistence();
    if (db) {
      const have = new Set((await db.getAll<{ id?: unknown }>('generations').catch(() => [])).map((g) => g.id));
      for (const g of generations) {
        const id = (g as { id?: unknown } | null)?.id;
        if (typeof id !== 'string' || have.has(id)) continue;
        await write((d) => d.put('generations', withSafeThumbnail(g)));
      }
    }
    const known = new Set(factory.map((f) => f.id));
    const before = factoryFavourites.size;
    for (const f of favourites) if (known.has(f)) factoryFavourites.add(f);
    if (factoryFavourites.size !== before) {
      saveFavourites();
      notifyOtherTabs();
    }
    markNonEmpty();
    publish();
    return summary(imported, present, rejected, null);
  }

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
        if (env.storage) db = await env.storage();
      } catch {
        db = null;
        writeFailed = true;
      }
      db?.onChanged(() => void refresh().catch(() => undefined)); // before the first read: a change during it is not lost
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
    async addGeneration(record) {
      askPersistence();
      await write((d) => d.put('generations', record));
      publish();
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
    setFactory(localized) {
      factory = localized;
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
    async importText(text, name = 'file') {
      const parsed = parseTransfer(text, def);
      if (!parsed.ok) return summary(0, 0, [{ name, reason: parsed.reason }], null);
      if (parsed.kind === 'patch') return library.importPatch(parsed.patch, parsed.provenance);
      return importBackup(parsed.entries, parsed.generations, parsed.favourites);
    },
    async importPatch(patch, provenance) {
      const hash = await contentHash(patch);
      for (const item of state.items) {
        if ((await hashOf(item)) === hash) return summary(0, 1, [], item.id);
      }
      const item = await library.addEntry({ origin: 'imported', patch, provenance: provenance ?? {} });
      return summary(1, 0, [], item.id);
    },
    async backup() {
      let generations: unknown[] = [];
      try {
        generations = db ? await db.getAll<unknown>('generations') : [];
      } catch {
        // records are an archive; the entries matter most
      }
      return JSON.stringify({
        format: 'otomancer-library',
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
      db?.close();
      db = null;
    },
  };
  return library;
}

