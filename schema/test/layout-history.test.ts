import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkLayoutHistory, computeLayout, definition, recordLayout } from '../src/index.ts';
import type { Layout, LayoutField, LayoutHistory } from '../src/index.ts';

const f = (path: string, scalar: 'int32' | 'float32' = 'int32'): { path: string; scalar: 'int32' | 'float32' } => ({ path, scalar });
const layoutOf = (version: number, fields: { path: string; scalar: 'int32' | 'float32' }[]): Layout => ({
  schemaVersion: version,
  size: fields.length * 4,
  fields: fields.map((x, i): LayoutField => ({ ...x, offset: i * 4 })),
});
const v1 = [f('schemaVersion'), f('tempo', 'float32'), f('a', 'float32'), f('b')];
const history: LayoutHistory = recordLayout({ versions: {} }, layoutOf(1, v1));

test('the same layout at the same schemaVersion passes', () => {
  assert.deepEqual(checkLayoutHistory(history, layoutOf(1, v1)), []);
});

test('a bump that appends fields at the end passes, and is recorded', () => {
  const bumped = layoutOf(2, [...v1, f('c', 'float32')]);
  assert.deepEqual(checkLayoutHistory(history, bumped), []);
  const next = recordLayout(history, bumped);
  assert.deepEqual(Object.keys(next.versions), ['1', '2']);
  assert.deepEqual(checkLayoutHistory(next, bumped), []);
});

test('a reordered field fails', () => {
  const problems = checkLayoutHistory(history, layoutOf(2, [v1[0]!, v1[1]!, v1[3]!, v1[2]!]));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /moved|inserted/);
});

test('a removed field fails', () => {
  const noB = checkLayoutHistory(history, layoutOf(2, v1.slice(0, 3)));
  assert.match(noB.join('\n'), /removed/);
  const noA = checkLayoutHistory(history, layoutOf(2, [v1[0]!, v1[1]!, v1[3]!]));
  assert.match(noA.join('\n'), /removed/);
});

test('a retyped field fails', () => {
  const retyped = checkLayoutHistory(history, layoutOf(2, [v1[0]!, v1[1]!, f('a', 'int32'), v1[3]!]));
  assert.match(retyped.join('\n'), /retyped.*a/);
});

test('a field added anywhere but the end fails', () => {
  const problems = checkLayoutHistory(history, layoutOf(2, [v1[0]!, v1[1]!, f('new'), v1[2]!, v1[3]!]));
  assert.match(problems.join('\n'), /inserted|moved/);
});

test('appending fields without bumping schemaVersion fails: older blobs of that version would no longer fit', () => {
  const problems = checkLayoutHistory(history, layoutOf(1, [...v1, f('c')]));
  assert.match(problems.join('\n'), /schemaVersion/);
});

test('going back to an older schemaVersion fails', () => {
  const two = recordLayout(history, layoutOf(2, [...v1, f('c')]));
  assert.match(checkLayoutHistory(two, layoutOf(1, v1)).join('\n'), /lower/);
});

test('the committed history matches the current definition layout', async () => {
  const { loadLayoutHistory } = await import('../src/cli.ts');
  const committed = loadLayoutHistory();
  assert.deepEqual(checkLayoutHistory(committed, computeLayout(definition)), []);
  assert.deepEqual(Object.keys(committed.versions), ['1']);
});

test('the generator fails the build when the definition breaks the recorded layout', async () => {
  const { generateAll, loadLayoutHistory } = await import('../src/cli.ts');
  const recorded = loadLayoutHistory();
  const fields = [...recorded.versions['1']!];
  [fields[2], fields[3]] = [fields[3]!, fields[2]!]; // the record says the first two Engine parameters came the other way round
  assert.throws(() => generateAll(definition, {}, { versions: { '1': fields } }), /append-only/);
  assert.throws(() => generateAll(definition, {}, { versions: { '1': recorded.versions['1']!.slice(0, -1) } }), /without raising schemaVersion/);
  assert.doesNotThrow(() => generateAll(definition, {}, recorded));
});
