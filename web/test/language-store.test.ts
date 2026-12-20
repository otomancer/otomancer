import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLanguageStore } from '../src/i18n/languageStore.ts';
import { translate } from '../src/i18n/translate.ts';
import { pseudoLocalize, sourceLanguageOf } from '../src/i18n/pseudo.ts';
import { loadSavedLanguage, saveLanguage } from '../src/i18n/settings.ts';
import type { KeyValueStorage } from '../src/i18n/settings.ts';

function setup(initial = 'en', available: readonly string[] = ['en', 'it', 'en-XA']) {
  const calls: Array<[string, unknown]> = [];
  const store = createLanguageStore({
    initial,
    available,
    setLocale: (locale, options) => void calls.push([locale, options]),
  });
  return { store, calls };
}

test('the store starts on the initial language and applies it to the message runtime without a reload', () => {
  const { store, calls } = setup('it');
  assert.equal(store.current, 'it');
  assert.deepEqual(calls, [['it', { reload: false }]]);
});

test('switching changes the language, tells subscribers, and never asks the runtime to reload', () => {
  const { store, calls } = setup();
  const seen: string[] = [];
  store.subscribe((l) => seen.push(l));
  assert.equal(store.set('it'), true);
  assert.equal(store.current, 'it');
  assert.deepEqual(seen, ['it']);
  for (const [, options] of calls) assert.deepEqual(options, { reload: false });
});

test('a language that is not available is refused and nothing changes', () => {
  const { store, calls } = setup();
  const seen: string[] = [];
  store.subscribe((l) => seen.push(l));
  assert.equal(store.set('tlh'), false);
  assert.equal(store.current, 'en');
  assert.deepEqual(seen, []);
  assert.equal(calls.length, 1);
});

test('choosing the language already active tells nobody', () => {
  const { store } = setup();
  let n = 0;
  store.subscribe(() => n++);
  store.set('en');
  assert.equal(n, 0);
});

test('the store hands the chosen language to the runtime hook, which maps the pseudo-locale to English', () => {
  const { store, calls } = setup();
  store.set('en-XA');
  assert.deepEqual(calls.at(-1), ['en-XA', { reload: false }]);
  assert.equal(sourceLanguageOf('en-XA'), 'en');
  assert.equal(sourceLanguageOf('en'), 'en');
});

test('an unsubscribed listener is not called', () => {
  const { store } = setup();
  let n = 0;
  const off = store.subscribe(() => n++);
  off();
  store.set('it');
  assert.equal(n, 0);
});

test('a store cannot start on a language that is not available', () => {
  assert.throws(() => setup('tlh'));
});

const greeting = (inputs: { name: string }, options?: { locale?: string }) => `Hello ${inputs.name} (${options?.locale})`;

test('translate passes the language explicitly to the message function', () => {
  assert.equal(translate(greeting, { name: 'Ada' }, 'en', { pseudo: null }), 'Hello Ada (en)');
});

test('translate renders the pseudo-locale from English when the build allows it', () => {
  const out = translate(greeting, { name: 'Ada' }, 'en-XA', { pseudo: pseudoLocalize });
  assert.ok(out.startsWith('[') && out.endsWith(']') && out.includes('Ĥéļļö Áðá'), out);
});

test('translate never pseudo-localizes when the build does not allow it', () => {
  assert.equal(translate(greeting, { name: 'Ada' }, 'en-XA', { pseudo: null }), 'Hello Ada (en)');
});

function memoryStorage(initial: Record<string, string> = {}): KeyValueStorage & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => void (data[k] = v),
  };
}

test('the chosen language is saved in the versioned settings object and read back', () => {
  const storage = memoryStorage();
  assert.equal(loadSavedLanguage(storage), null);
  saveLanguage(storage, 'it');
  assert.equal(loadSavedLanguage(storage), 'it');
  assert.equal(JSON.parse(storage.data['otomancer.settings']!).version, 1);
});

test('saving the language keeps the other settings', () => {
  const storage = memoryStorage({ 'otomancer.settings': JSON.stringify({ version: 1, tempoLock: true }) });
  saveLanguage(storage, 'fr');
  assert.deepEqual(JSON.parse(storage.data['otomancer.settings']!), { version: 1, tempoLock: true, language: 'fr' });
});

test('corrupt or unavailable storage means no saved language, not an error', () => {
  assert.equal(loadSavedLanguage(memoryStorage({ 'otomancer.settings': '{nope' })), null);
  assert.equal(loadSavedLanguage(memoryStorage({ 'otomancer.settings': '[1]' })), null);
  assert.equal(loadSavedLanguage(memoryStorage({ 'otomancer.settings': '{"language":7}' })), null);
  const broken: KeyValueStorage = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(loadSavedLanguage(broken), null);
  assert.doesNotThrow(() => saveLanguage(broken, 'it'));
});
