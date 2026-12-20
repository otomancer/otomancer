import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@otomancer/schema';
import { uiGroups, uiParams } from '@otomancer/schema/generated/ui-metadata.ts';
import { groupMessage, paramMessage } from '../src/i18n/schemaText.ts';
import { filterParams } from '../src/state/paramTable.ts';
import { initPatch } from '@otomancer/schema';

// The editor's meanings and group names are messages: English is the schema's text, the others come from overlays.

test('every parameter has a meaning and every group a name, in every compiled language', async () => {
  const { locales } = await import('../src/paraglide/runtime.js');
  for (const locale of locales) {
    for (const p of uiParams) assert.ok(paramMessage(p.id)({}, { locale }).length > 0, `${locale} ${p.id}`);
    for (const g of uiGroups) assert.ok(groupMessage(g.id)({}, { locale }).length > 0, `${locale} ${g.id}`);
  }
});

test('English meanings are the schema meanings, the other languages differ from them', async () => {
  const { locales } = await import('../src/paraglide/runtime.js');
  for (const p of uiParams) assert.equal(paramMessage(p.id)({}, { locale: 'en' }), p.meaning);
  for (const locale of locales.filter((l) => l !== 'en')) {
    const same = uiParams.filter((p) => paramMessage(p.id)({}, { locale }) === p.meaning);
    // A short jargon meaning such as the dry/wet mix may legitimately read the same; a pile of them means untranslated text.
    assert.ok(same.length <= 3, `${locale} left meanings in English: ${same.map((p) => p.id).join(', ')}`);
  }
});

test('search finds a parameter by its translated meaning', () => {
  const patch = initPatch(definition);
  const found = filterParams({ params: uiParams, patch, definition, query: 'zzzz', group: null, changedOnly: false, extraText: (id) => (id === 'filter.cutoff' ? 'zzzz' : '') });
  assert.deepEqual(found.map((p) => p.id), ['filter.cutoff']);
});
