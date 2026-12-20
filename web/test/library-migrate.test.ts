import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { contentHash } from '../src/library/hash.ts';
import { migratePatch, MIGRATIONS } from '../src/library/migrate.ts';
import { loadInit } from '../src/factory/factory.ts';

const init = () => structuredClone(loadInit().patch) as unknown as Record<string, unknown> & { schemaVersion: number; name: string; macros: { name: string; value: number }[]; tempo: number };

test('v1 has no migrations, and a current Patch passes through unchanged', () => {
  assert.deepEqual(Object.keys(MIGRATIONS), []);
  const patch = init();
  const result = migratePatch(patch, { migrations: MIGRATIONS, current: definition.schemaVersion });
  assert.deepEqual(result, { ok: true, patch });
});

test('the chain runs N to N+1 in order and stamps each version, leaving the stored original alone', () => {
  const stored = { schemaVersion: 1, name: 'x', a: 1 };
  const before = structuredClone(stored);
  const migrations = {
    1: (p: Record<string, unknown>) => ({ ...p, b: (p.a as number) + 1 }),
    2: (p: Record<string, unknown>) => ({ ...p, c: (p.b as number) * 10 }),
  };
  const result = migratePatch(stored, { migrations, current: 3 });
  assert.deepEqual(result, { ok: true, patch: { schemaVersion: 3, name: 'x', a: 1, b: 2, c: 20 } });
  assert.deepEqual(stored, before);
});

test('a Patch from a newer version is rejected as "created with a newer version"', () => {
  const result = migratePatch({ ...init(), schemaVersion: definition.schemaVersion + 1 }, { migrations: MIGRATIONS, current: definition.schemaVersion });
  assert.deepEqual(result, { ok: false, reason: 'newer', schemaVersion: definition.schemaVersion + 1 });
});

test('a Patch with no usable schemaVersion, or a gap in the chain, is rejected as invalid', () => {
  assert.deepEqual(migratePatch({ name: 'x' }, { migrations: {}, current: 1 }), { ok: false, reason: 'invalid' });
  assert.deepEqual(migratePatch(null, { migrations: {}, current: 1 }), { ok: false, reason: 'invalid' });
  assert.deepEqual(migratePatch({ schemaVersion: 1 }, { migrations: {}, current: 2 }), { ok: false, reason: 'invalid' });
});

test('the content hash ignores the Patch name and Macro names but sees the sound', async () => {
  const a = init();
  const b = init();
  b.name = 'Renamed';
  b.macros[0]!.name = 'Brightness';
  assert.equal(await contentHash(a), await contentHash(b));
  const c = init();
  c.tempo = 99;
  assert.notEqual(await contentHash(a), await contentHash(c));
  assert.match((await contentHash(a))!, /^[0-9a-f]{64}$/);
});

test('the content hash does not depend on key order', async () => {
  const a = init();
  const reordered = Object.fromEntries(Object.entries(a).reverse());
  assert.equal(await contentHash(a), await contentHash(reordered));
});

test('the content hash is taken after migration, so versions of one sound dedupe', async () => {
  const old = { schemaVersion: 1, name: 'n', macros: [], v: 1 };
  const migrations = { 1: (p: Record<string, unknown>) => ({ ...p, v: 2 }) };
  const current = { schemaVersion: 2, name: 'other', macros: [], v: 2 };
  assert.equal(await contentHash(old, { migrations, current: 2 }), await contentHash(current, { migrations, current: 2 }));
});

test('the content hash of an unreadable or newer Patch is null', async () => {
  assert.equal(await contentHash({ schemaVersion: 99, name: 'x' }), null);
  assert.equal(await contentHash('nope'), null);
});
