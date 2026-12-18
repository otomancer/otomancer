import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@llm-synth/schema';
import { uiGroups, uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';
import { filterParams, macrosTargeting } from '../src/state/paramTable.ts';
import { withParam } from '../src/state/params.ts';
import { loadInit } from '../src/factory/factory.ts';

const init = loadInit().patch;
const ids = (rows: readonly { id: string }[]) => rows.map((r) => r.id);
const all = (over: Partial<Parameters<typeof filterParams>[0]> = {}) =>
  filterParams({ params: uiParams, patch: init, definition, query: '', group: null, changedOnly: false, ...over });

test('with no filter, every one of the 83 parameters is listed, in schema order', () => {
  const rows = all();
  assert.equal(rows.length, 83);
  assert.deepEqual(ids(rows), uiParams.map((p) => p.id));
});

test('search matches the id and the meaning, ignoring case', () => {
  assert.ok(ids(all({ query: 'CUTOFF' })).includes('filter.cutoff'));
  const byMeaning = all({ query: 'wavetable the oscillator reads' });
  assert.deepEqual(ids(byMeaning), ['oscA.table', 'oscB.table']);
  assert.deepEqual(ids(all({ query: '  ' })).length, 83);
  assert.deepEqual(ids(all({ query: 'no such thing' })), []);
});

test('a translated meaning can be searched as well', () => {
  const rows = all({ query: 'taglio', extraText: (id) => (id === 'filter.cutoff' ? 'Frequenza di taglio' : '') });
  assert.deepEqual(ids(rows), ['filter.cutoff']);
});

test('the group filter keeps one group', () => {
  const rows = all({ group: 'filter' });
  assert.ok(rows.length > 3);
  assert.ok(rows.every((r) => r.group === 'filter'));
  assert.ok(uiGroups.some((g) => g.id === 'filter'));
});

test('"changed only" keeps what differs from the default or is targeted by a Macro', () => {
  assert.deepEqual(ids(all({ changedOnly: true })), []);
  const edited = withParam(init, 'filter.cutoff', 500);
  assert.deepEqual(ids(all({ patch: edited, changedOnly: true })), ['filter.cutoff']);
  const back = withParam(edited, 'filter.cutoff', 12000);
  assert.deepEqual(ids(all({ patch: back, changedOnly: true })), []);

  const targeted = { ...init, macros: init.macros.map((m, i) => (i === 2 ? { ...m, targets: [{ param: 'filter.resonance', amount: 20 }] } : m)) };
  assert.deepEqual(ids(all({ patch: targeted, changedOnly: true })), ['filter.resonance']);
  assert.deepEqual(macrosTargeting(targeted, 'filter.resonance'), [2]);
  assert.deepEqual(macrosTargeting(targeted, 'filter.cutoff'), []);
});

test('filters combine', () => {
  const edited = withParam(withParam(init, 'filter.cutoff', 500), 'oscA.level', 10);
  assert.deepEqual(ids(all({ patch: edited, changedOnly: true, group: 'filter' })), ['filter.cutoff']);
  assert.deepEqual(ids(all({ patch: edited, changedOnly: true, query: 'level' })), ['oscA.level']);
});
