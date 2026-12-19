// The content hash ([Library v1, Library entry](../../../docs/library.md#library-entry)): SHA-256 over the canonical
// Patch JSON migrated to the current `schemaVersion`, without any display text (the Patch name and the Macro names).
// Two Patches that differ only in names are the same sound. It is derived, never stored.
import { migratePatch } from './migrate.ts';
import type { MigrateOptions } from './migrate.ts';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The hash as 64 hex digits, or null for a Patch that cannot be migrated (unreadable, or from a newer version). */
export async function contentHash(stored: unknown, options?: MigrateOptions): Promise<string | null> {
  const migrated = migratePatch(stored, options);
  if (!migrated.ok) return null;
  const { name: _name, ...sound } = migrated.patch;
  const macros = Array.isArray(sound.macros) ? sound.macros.map((m) => (typeof m === 'object' && m !== null ? { ...m, name: undefined } : m)) : sound.macros;
  const bytes = new TextEncoder().encode(canonical({ ...sound, macros }));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
