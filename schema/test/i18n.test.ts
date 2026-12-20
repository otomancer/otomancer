import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { definition } from '../src/index.ts';
import { loadOverlays, writeGenerated } from '../src/cli.ts';
import { checkOverlay, emitMessages, groupIds, groupKey, paramKey } from '../src/emit/messages.ts';
import type { Overlay } from '../src/emit/messages.ts';

// The parameter meanings and group names of the editor are Paraglide messages (docs/localization.md, Message
// mechanism). English comes from the schema itself; every other language from `schema/i18n/<tag>.json`.

// The UI languages are the locales of the inlang project: the one list.
const UI_TAGS: string[] = JSON.parse(readFileSync(fileURLToPath(new URL('../../web/project.inlang/settings.json', import.meta.url)), 'utf8')).locales;

const complete = (suffix: string): Overlay => ({
  groups: Object.fromEntries(groupIds(definition).map((id) => [id, `${id}${suffix}`])),
  params: Object.fromEntries(definition.params.map((p) => [p.id, `${p.id}${suffix}`])),
});

test('message keys are plain identifiers derived from the ids', () => {
  assert.equal(paramKey('filter.cutoff'), 'param_filter_cutoff');
  assert.equal(paramKey('mod[2].amount'), 'param_mod2_amount');
  assert.equal(groupKey('fx.drive'), 'group_fx_drive');
  assert.equal(groupKey('mod[0]'), 'group_mod0');
});

test('the English messages are the schema meanings and the group labels', () => {
  const en = JSON.parse(emitMessages(definition, {}).en!);
  assert.equal(en.param_filter_cutoff, definition.params.find((p) => p.id === 'filter.cutoff')!.meaning);
  assert.equal(en.group_oscA, 'Osc A');
  assert.equal(en.group_mod0, 'Mod 1');
  assert.equal(Object.keys(en).length, 1 + definition.params.length + groupIds(definition).length);
});

test('an overlay becomes that language\'s messages under the same keys', () => {
  const out = emitMessages(definition, { it: complete('-it') });
  const it = JSON.parse(out.it!);
  assert.equal(it.param_filter_cutoff, 'filter.cutoff-it');
  assert.equal(it.group_fx_drive, 'fx.drive-it');
  assert.deepEqual(Object.keys(it), Object.keys(JSON.parse(out.en!)));
});

test('an overlay must cover exactly the schema ids', () => {
  const ok = complete('x');
  assert.deepEqual(checkOverlay(definition, ok), []);
  const { 'filter.cutoff': _gone, ...params } = ok.params;
  const broken = { groups: { ...ok.groups, 'nope': 'x' }, params };
  const problems = checkOverlay(definition, broken);
  assert.ok(problems.some((p) => /missing.*filter\.cutoff/.test(p)), problems.join('\n'));
  assert.ok(problems.some((p) => /unknown.*nope/.test(p)), problems.join('\n'));
  assert.throws(() => emitMessages(definition, { de: broken }), /de.*filter\.cutoff/s);
});

test('an empty overlay text is a problem', () => {
  const bad = { ...complete('x'), params: { ...complete('x').params, 'filter.cutoff': '' } };
  assert.ok(checkOverlay(definition, bad).some((p) => /empty.*filter\.cutoff/.test(p)));
});

test('the generator writes one message file per language, from the schema and every schema/i18n overlay', () => {
  const dir = mkdtempSync(join(tmpdir(), 'otomancer-msgs-'));
  const written = writeGenerated(definition, dir, { fr: complete('-fr') });
  assert.deepEqual(written.filter((n) => n.startsWith('messages/')).sort(), ['messages/en.json', 'messages/fr.json']);
  assert.equal(JSON.parse(readFileSync(join(dir, 'messages/fr.json'), 'utf8')).param_filter_cutoff, 'filter.cutoff-fr');
});

test('every overlay in schema/i18n is complete and belongs to a UI language', () => {
  const overlays = loadOverlays();
  assert.deepEqual(Object.keys(overlays).sort(), UI_TAGS.filter((t) => t !== 'en').sort());
  for (const [tag, overlay] of Object.entries(overlays)) assert.deepEqual(checkOverlay(definition, overlay), [], tag);
});
