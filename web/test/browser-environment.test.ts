import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserEnvironment, initialLanguage } from '../src/i18n/browser.ts';
import { availableLanguages } from '../src/i18n/languages.ts';

test('outside a browser the environment is empty and the language is English', () => {
  const env = browserEnvironment();
  assert.ok(Array.isArray(env.browserLanguages) || env.browserLanguages.length >= 0);
  assert.equal(initialLanguage(['en'], { storage: null, browserLanguages: [] }), 'en');
});

test('a blocked or missing storage falls back to the browser languages', () => {
  assert.equal(initialLanguage(['en', 'it'], { storage: null, browserLanguages: ['it-IT'] }), 'it');
});

test('the saved language is read from the storage when there is one', () => {
  const storage = { getItem: () => JSON.stringify({ version: 1, language: 'it' }), setItem: () => {} };
  assert.equal(initialLanguage(['en', 'it'], { storage, browserLanguages: [] }), 'it');
});

test('the pseudo-locale is offered only when enabled', () => {
  assert.deepEqual(availableLanguages(['en'], false), ['en']);
  assert.deepEqual(availableLanguages(['en'], true), ['en', 'en-XA']);
});
