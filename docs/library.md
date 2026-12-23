# Library, persistence and sharing — v1

Status: decided by *Library, persistence and sharing*. Terms follow `CONTEXT.md`. This document belongs to the `library` module in [Application architecture v1](architecture.md).

## Storage

- **Library**: the `library` module talks to a `LibraryStorage` interface (`web/src/library/storage.ts`), never to IndexedDB. The web app's implementation is IndexedDB, through a thin promise wrapper such as `idb` (no ORM); an in-memory implementation backs the unit tests; the Plugin's file backend ([ADR 0004](adr/0004-plugin-library-on-disk.md), [Plugin window, Library](plugin-window.md#library)) is a further implementation: one JSON file per entry in a per-user folder, shared by every instance, reached through the webview bridge. The interface's optional `skipped()` names the stored items a `getAll` could not read; the Library shows them in a banner, leaving the rest of the Library working. The interface also carries the change notification: `notifyChanged()` after a write, `onChanged()` when another holder (another tab, later another Plugin instance) wrote. It has two stores:
  - `entries` holds Library entries;
  - `generations` holds Generation records.
  - In IndexedDB, the database version tracks only the store layout. It is independent of the Patch `schemaVersion`.
- **Settings**: unchanged. They stay in their own versioned `localStorage` object ([architecture](architecture.md#settings)) and are never part of the Library or any export.
- **Persistence**: `navigator.storage.persist()` is requested when the first Generation or the first save is stored. Settings shows whether persistence was granted and how much storage is used.
- **Factory Patches** are not in IndexedDB (see [Factory Patches](#factory-patches)).

## Library entry

A Library entry is one Patch in the Library. It has two parts.

| part | fields | mutability |
|---|---|---|
| **immutable** | `id` (UUID; `factory:<slug>` for factory Patches), `createdAt`, `origin`, `patch` (canonical Patch JSON, stored at its own `schemaVersion`), `provenance` | written once at creation; never changed |
| **label** | `name` (display name), `favourite` | the only fields edited in place |

- **The sound never changes.** Saving an edit creates a new entry with `origin: saved`.
- **Renaming** changes only `label.name`. The stored `patch.name` keeps the original name, for example the one the LLM chose. Whenever a Patch leaves the Library — loaded into the engine, exported or shared — the label's name is written into the outgoing copy.
- **Content hash**: a hash of the canonical Patch JSON **migrated to the current `schemaVersion`**, without any display text: no `name` and no Macro names. Two Patches that differ only in names, for example one factory Patch in two UI languages, are the same sound. It is derived, not stored as part of the immutable entry: it is computed at compare time or cached keyed by `schemaVersion`, so dedupe still works across schema versions.

### Origins and provenance

`origin` is one of `variation`, `capture`, `factory`, `imported` or `saved`. A Refinement is not an origin: it is a Generation with `kind: refinement`, and its Variations are `variation` entries.

`provenance` is a **text snapshot** taken at creation. It never depends on another entry or record still existing. Local ids sit alongside it only as links, which work while the target exists.

| origin | provenance |
|---|---|
| `variation` (Generation `new`) | the Prompt, the Variation's Explanation, provider/model, and links to its Generation record and Variation index |
| `variation` (Generation `refinement`) | the original Prompt, the **chain** of Refinement instructions up to this one, the Explanation, provider/model, and links to its Generation and the refined entry |
| `variation` from an image | adds the **Image reading** (text) to the Prompt, if any; it travels in a share link or single-sound export when provenance is included, and the toggle's label names it. The image and its thumbnail never do |
| `saved` | the source entry's provenance copied as is, plus "edited from \<source name\>" and a link to the source |
| `capture` | both sides' provenance (each with its Prompt if it has one), their names, the Morph position, and links to both parents |
| `imported` | what the file or link carried (Prompt, chain, Explanation), or nothing |
| `factory` | a curated Prompt, written the way a user would write it, and an Explanation, shown in the UI language ([Factory Patches](factory-patches.md)); none for `factory:init` |

- The Prompt is **not** part of the Patch schema. It sits beside the Patch in the entry and in "Patch with provenance" files. The core and the LLM never see it inside a Patch.
- **The Refinement text chain** sent to the LLM ([Generation contract, Refinement](generation-contract.md#refinement)) is read from the refined entry's provenance. It is not rebuilt by walking Generations. It is sent whenever the entry's provenance has a Prompt. A `capture` entry sends no Prompt, because it has two parents.

## Generation records

- A Generation record (fields: [Generation contract](generation-contract.md#generation-record)) lives in `generations`.
- For an `ok` Variation, the record holds the **id of its Library entry** instead of a copy of the Patch. A `failed` Variation exists only in the record and creates no entry.
- The record is an archive of usage, cost, latency, retries, validation reports and failures. Entries never depend on it: deleting a record removes nothing from any entry.

## Factory Patches

- They ship as a **bundled read-only JSON asset**, versioned with the app release, and are never copied into IndexedDB. The rail merges them into the view.
- Each factory Patch has a stable id `factory:<slug>` and passes through `validation`, like every other source.
- Favourites on factory Patches are stored on the user side, as a set of ids in their own `localStorage` key (not in Settings, not in IndexedDB), so they survive updates.
- Editing a factory Patch and saving it creates a `saved` entry.
- **Localized text.** A factory Patch's name, Macro names, Prompt and Explanation are shown in the UI language, from a per-language overlay, falling back to English. Whenever a factory Patch leaves the Library (loaded, exported, shared, saved as an edit), it carries the texts the user sees ([Factory Patches, Localization](factory-patches.md#localization-of-factory-text)).
- **Frozen sound.** A released slug's sound never changes except through schema migrations. A corrected sound gets a new slug.
- If a release removes a factory Patch, it disappears from the Library. Entries derived from it keep its name in their provenance text. A favourite pointing at a missing id is dropped silently.

## Migrations

- **Lazy on read.** Entries store the Patch at the `schemaVersion` it was created with. The chain of pure TypeScript migrations N → N+1 ([Patch schema, Versioning rule](patch-schema.md#versioning-rule)) runs on every load. The stored original is never rewritten, so a faulty migration can be fixed later.
- A Patch whose `schemaVersion` is **newer than the app's** is rejected with "created with a newer version". This applies to import, a share link and a backup.

## Retention and deletion

- v1 has no automatic pruning. Every successful Variation is kept as history. At about 3–4 KB per Patch, 10,000 Variations take about 30–40 MB.
- The user can delete single entries, and **Clear history** deletes non-favourite `variation` entries and all Generation records. A favourite Variation stays as an entry even if its record goes: its provenance is a snapshot, so the entry loses only its link to usage and cost.
- Deletion is **always safe**: provenance and Refinement chains are snapshots, so deleting an ancestor breaks nothing. It only stops a link from resolving.

## Export and import

There are three file shapes, and import recognises all of them.

| shape | content | when |
|---|---|---|
| **bare Patch** | the canonical Patch JSON, with the label's name | single-sound export, provenance toggle off (default) |
| **Patch with provenance** | `{ "patch": {…}, "provenance": {…} }` | single-sound export, provenance toggle on |
| **Library backup** | `{ "format": "otomancer-library", "version": 1, "exportedAt", "entries": [...], "generations": [...], "favourites": [...] }` | Export of the whole Library |

- A backup always includes provenance and Generation records, with Prompts, thumbnails of Reference images, usage and costs. The export button's tooltip says so. It keeps local ids, because they are valid there. It never includes settings or API keys.
- Outside a backup, provenance travels only as text, never as local ids.
- **Import rules:**
  - every Patch passes through `validation` with the import rules: clamp and report out-of-range values; **reject** unknown keys, duplicates and over-long arrays, never repair them ([Generation contract, Validation and repair](generation-contract.md#validation-and-repair));
  - **backup**: merge; an entry or record whose id already exists is skipped;
  - **bare Patch / Patch with provenance**: if an entry with the same content hash exists, no entry is created and the existing one is selected (its provenance is immutable, so it is not enriched). Otherwise a new `imported` entry is created;
  - afterwards a summary says "N imported, M already present, K rejected", listing each rejection with its reason.
- Elsewhere in the Library, content duplicates are allowed (for example, two identical Variations).

## Share via URL

- **Transport**: the payload goes in the URL **fragment**, so a static host never receives it. Encoding: `#p1.<data>`, where `p1` is the share-format version and `<data>` is the bare Patch or the Patch-with-provenance JSON, compressed with `CompressionStream('deflate-raw')` and encoded as base64url.
- **One Patch per link.**
- **Share dialog**: one toggle, **include provenance** (Prompt, Refinement chain, Explanation, parents as text), **off by default** for privacy. This replaces the prototype's two toggles.
- **Size**, measured on canonical JSON in the worst case (16 Pattern steps, 4 × 8 Macro targets, 6-note chord): about 3.9 KB of JSON becomes about 1.5 KB of fragment. With provenance (a Prompt, a two-step chain, an ~800-character Explanation), the fragment is about 1.9 KB. No length cap is needed.

### Opening a share link

1. The app reads the fragment and clears it at once with `history.replaceState`.
2. It decodes, migrates and validates the Patch with the import rules. A malformed or rejected link shows a message and changes nothing.
3. It loads the Patch as the current Patch (one undo step) and shows a banner: "Shared: \<name\> — Save to Library / Dismiss". If provenance is present, the banner shows it. If the engine is not running yet, the Patch is loaded and becomes audible after the first user gesture, as usual.
4. Nothing is stored until **Save to Library**, which creates an `imported` entry with the link's provenance, or selects an existing entry with the same content hash.

## Browsing

- **Filters**: All, History (`variation`), Favourites, Factory, Captured, Imported, Saved.
- **Search** covers the label name, the Prompt or instruction chain, the Explanation and the Macro names. It runs on local text with no LLM.
- **Order**: newest first.
- **Perform mode** ◀ ▶ step through the list under the rail's active filter, so with Favourites selected they browse only favourites.

## Failure handling

- **A failed write** (quota exceeded, private browsing, storage denied): the Generation or Capture still stays in memory and keeps playing. A banner says the Library could not be saved and offers **Export now**. A storage error never discards the current sound.
- **Eviction**: a `localStorage` marker records that the Library was not empty. If at startup the Library is empty, the marker says it was not, and persistence was not granted, the app says the browser cleared the Library.
- **Several tabs**: writes are IndexedDB transactions with no app-level lock. The storage's change notification (a `BroadcastChannel` for IndexedDB) tells other tabs to refresh their rail. Undo and the current Patch are per tab. Concurrent label edits (name, favourite) take the last write.
