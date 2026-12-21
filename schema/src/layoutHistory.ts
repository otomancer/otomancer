import type { Layout, Scalar } from './layout.ts';

/**
 * The binary layout of every released `schemaVersion`, as `path:scalar` in blob order (committed: `schema/layout-history.json`).
 * The layout is append-only across versions (ADR 0003): a new version may only add fields at the end, and an older,
 * shorter blob is completed with the defaults. The generator checks every definition against this record.
 */
export interface LayoutHistory {
  versions: Record<string, string[]>;
}

const entry = (f: { path: string; scalar: Scalar }): string => `${f.path}:${f.scalar}`;
const pathOf = (e: string): string => e.slice(0, e.lastIndexOf(':'));

/** What `next` does to `prev`, when `prev` is not a prefix of it. Empty if `prev` is a prefix. */
function differences(prev: readonly string[], next: readonly string[], from: string, to: string): string[] {
  for (let i = 0; i < prev.length; i++) {
    if (next[i] === prev[i]) continue;
    const path = pathOf(prev[i]!);
    const now = next.find((e) => pathOf(e) === path);
    const where = `schemaVersion ${from} -> ${to}, field ${i} (${path})`;
    if (now === undefined) return [`${where}: a field was removed; the binary layout is append-only`];
    if (now !== prev[i]) return [`${where}: a field was retyped (${prev[i]!.slice(path.length + 1)} -> ${now.slice(path.length + 1)}); the binary layout is append-only`];
    return [`${where}: a field was moved, or another was inserted before the end; new fields go at the end`];
  }
  return [];
}

/** Problems with `layout` (the current definition) against the recorded versions; empty when it is allowed. */
export function checkLayoutHistory(history: LayoutHistory, layout: Layout): string[] {
  const version = layout.schemaVersion;
  const current = layout.fields.map(entry);
  const recorded = Object.keys(history.versions).map(Number).sort((a, b) => a - b);
  const problems: string[] = [];

  // The record itself must be a chain of prefixes.
  for (let i = 1; i < recorded.length; i++) {
    problems.push(...differences(history.versions[recorded[i - 1]!]!, history.versions[recorded[i]!]!, String(recorded[i - 1]), String(recorded[i])));
  }
  if (!Number.isInteger(version) || version < 1) return [...problems, `schemaVersion ${version} is not a positive integer`];

  const newest = recorded[recorded.length - 1];
  if (newest !== undefined && version < newest) {
    return [...problems, `schemaVersion ${version} is lower than the recorded schemaVersion ${newest}`];
  }
  const same = history.versions[String(version)];
  if (same) {
    const d = differences(same, current, String(version), String(version));
    if (d.length > 0) return [...problems, ...d];
    if (current.length !== same.length) {
      problems.push(`schemaVersion ${version}: the layout changed (${same.length} -> ${current.length} fields) without raising schemaVersion; older blobs of this version would no longer fit`);
    }
    return problems;
  }
  if (newest !== undefined) problems.push(...differences(history.versions[String(newest)]!, current, String(newest), String(version)));
  return problems;
}

/** The history with `layout` recorded under its schemaVersion (unchanged if it already is). */
export function recordLayout(history: LayoutHistory, layout: Layout): LayoutHistory {
  const key = String(layout.schemaVersion);
  if (history.versions[key]) return history;
  return { versions: { ...history.versions, [key]: layout.fields.map(entry) } };
}

/** Blob size in bytes of each recorded version, in version order from 1 (every field is 4 bytes). */
export function blobSizes(history: LayoutHistory): number[] {
  const newest = Math.max(0, ...Object.keys(history.versions).map(Number));
  return Array.from({ length: newest }, (_, i) => (history.versions[String(i + 1)]?.length ?? 0) * 4);
}
