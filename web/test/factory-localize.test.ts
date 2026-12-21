import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { IDBFactory } from 'fake-indexeddb';
import { indexedDbStorage } from '../src/library/idb-storage.ts';
import { initPatch, definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { loadFactory } from '../src/factory/factory.ts';
import { factoryOverlays, localizeFactory, localizedFactory } from '../src/factory/localize.ts';
import type { FactoryOverlay } from '../src/factory/localize.ts';
import { createLibrary } from '../src/library/library.ts';
import { refinementInput } from '../src/llm/refine.ts';
import { contentHash } from '../src/library/hash.ts';

// Factory text in the UI language (docs/factory-patches.md, Localization of factory text): the Library rail, the
// provenance, the outgoing copy and Refinement all carry the texts the user sees.

const base = (): PatchJson => {
  const patch = structuredClone(initPatch(definition));
  patch.name = 'Glass Rain';
  patch.macros = patch.macros.map((m, i) => ({ ...m, name: ['Shimmer', 'Drizzle', 'Frost', 'Hush'][i]! }));
  return patch;
};
const asset = () => loadFactory([{ id: 'factory:glass-rain', patch: base(), provenance: { prompt: 'rain on a glass roof', explanation: 'Tiny bright notes fall.' } }, { id: 'factory:init', patch: initPatch(definition) }]);
const italian: FactoryOverlay = {
  'glass-rain': { name: 'Pioggia di vetro', macros: ['Luccichio', 'Pioggerella', 'Gelo', 'Quiete'], prompt: 'pioggia su un tetto di vetro', explanation: 'Cadono piccole note brillanti.' },
};

test('a factory entry takes the overlay\'s name, Macro names, Prompt and Explanation; its sound is untouched', () => {
  const [glass] = localizeFactory(asset(), italian);
  assert.equal(glass!.patch.name, 'Pioggia di vetro');
  assert.deepEqual(glass!.patch.macros.map((m) => m.name), ['Luccichio', 'Pioggerella', 'Gelo', 'Quiete']);
  assert.equal(glass!.prompt, 'pioggia su un tetto di vetro');
  assert.equal(glass!.explanation, 'Cadono piccole note brillanti.');
  assert.deepEqual({ ...glass!.patch, name: '', macros: [] }, { ...base(), name: '', macros: [] });
  assert.deepEqual(glass!.patch.macros.map((m) => m.targets), base().macros.map((m) => m.targets));
});

test('a missing overlay or string falls back to English, and an entry without an overlay is returned as it is', () => {
  const partial = localizeFactory(asset(), { 'glass-rain': { name: 'Pioggia di vetro' } });
  assert.equal(partial[0]!.patch.name, 'Pioggia di vetro');
  assert.deepEqual(partial[0]!.patch.macros.map((m) => m.name), ['Shimmer', 'Drizzle', 'Frost', 'Hush']);
  assert.equal(partial[0]!.prompt, 'rain on a glass roof');
  const none = localizeFactory(asset(), {});
  assert.deepEqual(none, asset());
});

test('the input is not mutated', () => {
  const before = asset();
  localizeFactory(before, italian);
  assert.deepEqual(before, asset());
});

test('the bundled factory in English is the asset; the few-shot Patches stay English in every language', () => {
  const english = localizedFactory('en');
  assert.deepEqual(english, loadFactory());
  for (const language of ['it', 'fr', 'es', 'de', 'ja', 'zh-Hans'] as const) {
    const localized = localizedFactory(language);
    for (const slug of ['glacier-pad', 'rubber-bass', 'kalimba-ripples', 'radio-static']) {
      assert.deepEqual(localized.find((e) => e.id === `factory:${slug}`), english.find((e) => e.id === `factory:${slug}`), `${language} ${slug}`);
    }
    assert.ok(localized.find((e) => e.id === 'factory:init'));
  }
  assert.deepEqual(localizedFactory('en-XA' as never), english);
});

test('the Library lists the factory Patch in the new language and an outgoing copy carries what the user sees', async () => {
  const lib = createLibrary({ storage: () => indexedDbStorage(new IDBFactory(), null), local: null, storageManager: null }, asset());
  await lib.open();
  const seen: string[] = [];
  lib.subscribe((s) => seen.push(s.items.find((i) => i.id === 'factory:glass-rain')!.name));
  await lib.setFavourite('factory:glass-rain', true);
  lib.setFactory(localizeFactory(asset(), italian));
  const item = lib.state.items.find((i) => i.id === 'factory:glass-rain')!;
  assert.equal(item.name, 'Pioggia di vetro');
  assert.equal(item.favourite, true);
  assert.deepEqual(item.macroNames, ['Luccichio', 'Pioggerella', 'Gelo', 'Quiete']);
  assert.deepEqual(item.provenance, { prompt: 'pioggia su un tetto di vetro', explanation: 'Cadono piccole note brillanti.' });
  assert.equal(seen.at(-1), 'Pioggia di vetro');
  const copy = lib.read('factory:glass-rain');
  assert.ok(copy.ok);
  assert.equal(copy.patch.name, 'Pioggia di vetro');
  assert.deepEqual(copy.patch.macros.map((m) => m.name), ['Luccichio', 'Pioggerella', 'Gelo', 'Quiete']);
  // translations of the same factory Patch are one sound
  assert.equal(await contentHash(copy.patch), await contentHash(base()));
});

test('Refinement of a factory Patch sends the Prompt and Macro names the user sees', async () => {
  const lib = createLibrary({ storage: () => indexedDbStorage(new IDBFactory(), null), local: null, storageManager: null }, localizeFactory(asset(), italian));
  await lib.open();
  const item = lib.state.items.find((i) => i.id === 'factory:glass-rain')!;
  const copy = lib.read(item.id);
  assert.ok(copy.ok);
  const sent = refinementInput({ entryId: item.id, name: item.name, patch: copy.patch, provenance: item.provenance, macroNames: item.macroNames });
  assert.equal(sent.name, 'Pioggia di vetro');
  assert.deepEqual(sent.patch.macros.map((m) => m.name), ['Luccichio', 'Pioggerella', 'Gelo', 'Quiete']);
  assert.deepEqual(sent.chain, { prompt: 'pioggia su un tetto di vetro', refinements: [] });
});

test('the bundled overlays are exactly the translated locales of the inlang project', () => {
  const { locales, baseLocale } = JSON.parse(readFileSync(new URL('../project.inlang/settings.json', import.meta.url), 'utf8')) as { locales: string[]; baseLocale: string };
  assert.deepEqual(Object.keys(factoryOverlays).sort(), locales.filter((l) => l !== baseLocale).sort());
});
