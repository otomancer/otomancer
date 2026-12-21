# Plugin state holds the JSON Patch and an append-only binary blob

Status: proposed

A Plugin host restores a Plugin instance's state with the editor closed, during an offline render, for example. So the native side must play the state without TypeScript. The state therefore holds each Patch twice: as JSON (name, Provenance, the source of truth, migrated by the one TypeScript chain in `web/src/library/migrate.ts`) and as the flat binary Patch the core loads. The binary layout is append-only across `schemaVersion`s: new fields go at the end with a default, the schema generator rejects any other change, and the core accepts a shorter blob by filling in the defaults. When the editor opens, the UI rebuilds the Patch from the migrated JSON and rewrites the blob.

The state saves Patch A, Patch B, the Morph state (engaged, position) and the Macro positions. It saves copies, not references to Library entries, so a project opens the same on another machine. Latch is not saved.

## Considered options

- **Binary blob only**: every schema bump would need a C++ migration of the binary layout, a second migration chain beside the TypeScript one. Names and Provenance would need their own encoding.
- **JSON only**: the native side would have to parse, validate, clamp and migrate JSON in C++, again duplicating what TypeScript does.

## Consequences

- The core must accept a blob shorter than the current size, from an older `schemaVersion`, instead of rejecting it. `llm_load_patch` takes only full-size blobs; `llm_load_patch_sized(slot, bytes)` takes the older, shorter ones, and the layout history (`schema/layout-history.json`) tells the core each version's size.
- A schema bump that changes the meaning of an existing field, instead of adding one, still needs a C++ migration of the blob. The generator should make such a bump fail loudly.
