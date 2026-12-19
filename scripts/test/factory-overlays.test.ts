import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkFactoryOverlays, loadFactoryInputs } from '../lib/factoryOverlays.ts';
import type { FactoryOverlayInputs } from '../lib/factoryOverlays.ts';

// The factory overlay check (docs/localization.md, Producing and checking translations): every existing factory slug
// that is not few-shot has an overlay in every language; slots not yet made are no error; the few-shot set stays English.

const LANGS = ['it', 'fr', 'es', 'de', 'ja', 'zh-Hans'];
const full = (macros = ['a', 'b', 'c', 'd']) => ({ name: 'Nome', macros, prompt: 'p', explanation: 'e' });

function inputs(patch: Partial<FactoryOverlayInputs> = {}): FactoryOverlayInputs {
  return {
    languages: LANGS,
    macroNameLength: { min: 1, max: 24 },
    fewShot: ['shot'],
    slugs: {
      init: { name: 'Init', macros: [], },
      shot: { name: 'Shot', macros: ['A', 'B', 'C', 'D'], prompt: 'p', explanation: 'e' },
      pad: { name: 'Pad', macros: ['A', 'B', 'C', 'D'], prompt: 'p', explanation: 'e' },
    },
    overlays: Object.fromEntries(LANGS.map((l) => [l, { init: { name: 'Init' }, pad: full() }])),
    ...patch,
  };
}

test('a complete set of overlays passes', () => {
  assert.deepEqual(checkFactoryOverlays(inputs()), []);
});

test('a factory slug with no overlay in a language fails, naming the language and the slug', () => {
  const overlays = Object.fromEntries(LANGS.map((l) => [l, l === 'ja' ? { init: { name: 'Init' } } : { init: { name: 'Init' }, pad: full() }]));
  const problems = checkFactoryOverlays(inputs({ overlays }));
  assert.deepEqual(problems, ['ja: no overlay for pad']);
});

test('slots that are not made yet are no error: adding a slug is what demands its overlays', () => {
  assert.deepEqual(checkFactoryOverlays(inputs()), []);
  const more = inputs({ slugs: { ...inputs().slugs, 'new-slot': { name: 'New', macros: ['A', 'B', 'C', 'D'], prompt: 'p', explanation: 'e' } } });
  assert.equal(checkFactoryOverlays(more).length, LANGS.length);
  assert.match(checkFactoryOverlays(more)[0]!, /no overlay for new-slot/);
});

test('a missing language file fails', () => {
  const { de: _de, ...overlays } = inputs().overlays;
  assert.deepEqual(checkFactoryOverlays(inputs({ overlays })), ['de: no overlay file']);
});

test('the few-shot set stays English: an overlay for it fails', () => {
  const overlays = { ...inputs().overlays, fr: { init: { name: 'Init' }, pad: full(), shot: full() } };
  assert.deepEqual(checkFactoryOverlays(inputs({ overlays })), ['fr: shot is a few-shot Patch and stays English']);
});

test('an overlay for a slug that does not exist fails', () => {
  const overlays = { ...inputs().overlays, es: { init: { name: 'Init' }, pad: full(), ghost: { name: 'Fantasma' } } };
  assert.deepEqual(checkFactoryOverlays(inputs({ overlays })), ['es: overlay for unknown slug ghost']);
});

test('the texts must match what the Patch has: name, one name per named Macro, Prompt and Explanation if it has them', () => {
  const bad = (text: object) => checkFactoryOverlays(inputs({ overlays: { ...inputs().overlays, it: { init: { name: 'Init' }, pad: text } } }));
  assert.deepEqual(bad({ ...full(), name: ' ' }), ['it: pad: empty name']);
  assert.deepEqual(bad(full(['a', 'b', 'c'])), ['it: pad: needs 4 Macro names, has 3']);
  assert.deepEqual(bad(full(['a', 'b', 'c', ''])), ['it: pad: empty Macro name 4']);
  assert.deepEqual(bad(full(['a', 'b', 'c', 'x'.repeat(25)])), ['it: pad: Macro name 4 is 25 characters, the limit is 24']);
  assert.deepEqual(bad({ name: 'N', macros: ['a', 'b', 'c', 'd'], explanation: 'e' }), ['it: pad: missing prompt']);
  assert.deepEqual(bad({ ...full(), explanation: '' }), ['it: pad: empty explanation']);
  assert.deepEqual(bad({ ...full(), colour: 'x' }), ['it: pad: unknown field colour']);
  const init = checkFactoryOverlays(inputs({ overlays: { ...inputs().overlays, it: { init: { name: 'Init', prompt: 'x' }, pad: full() } } }));
  assert.deepEqual(init, ['it: init: has a prompt but the Patch has none']);
});

test('the repository\'s factory set and overlays pass', () => {
  const real = loadFactoryInputs();
  assert.deepEqual(real.languages, LANGS);
  assert.ok('init' in real.slugs && real.fewShot.length === 4);
  assert.deepEqual(checkFactoryOverlays(real), []);
});
