// Lazy migrations on read ([Library v1, Migrations](../../../docs/library.md#migrations)). Entries store the Patch at the
// `schemaVersion` it was created with; this chain of pure N -> N+1 steps runs on every load and never rewrites the
// stored original, so a faulty migration can be fixed later.
import { definition } from '@llm-synth/schema';

export type RawPatch = Record<string, unknown>;
/** Step N upgrades a Patch at `schemaVersion` N to N+1. */
export type Migrations = Readonly<Record<number, (patch: RawPatch) => RawPatch>>;

/** Empty in v1: the schema is at version 1. A schema bump adds its step here. */
export const MIGRATIONS: Migrations = {};

export interface MigrateOptions {
  readonly migrations?: Migrations;
  readonly current?: number;
}

export type MigrateResult =
  | { readonly ok: true; readonly patch: RawPatch }
  | { readonly ok: false; readonly reason: 'newer'; readonly schemaVersion: number }
  | { readonly ok: false; readonly reason: 'invalid' };

/** Brings a stored Patch to the current `schemaVersion`. A newer one is rejected ("created with a newer version"). */
export function migratePatch(stored: unknown, options: MigrateOptions = {}): MigrateResult {
  const migrations = options.migrations ?? MIGRATIONS;
  const current = options.current ?? definition.schemaVersion;
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return { ok: false, reason: 'invalid' };
  let patch = stored as RawPatch;
  const version = patch.schemaVersion;
  if (!Number.isInteger(version) || (version as number) < 1) return { ok: false, reason: 'invalid' };
  if ((version as number) > current) return { ok: false, reason: 'newer', schemaVersion: version as number };
  for (let v = version as number; v < current; v++) {
    const step = migrations[v];
    if (!step) return { ok: false, reason: 'invalid' };
    patch = { ...step(patch), schemaVersion: v + 1 };
  }
  return { ok: true, patch };
}
