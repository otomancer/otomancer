import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../src/i18n/detect.ts';

const ALL = ['en', 'it', 'fr', 'es', 'de', 'ja', 'zh-Hans'] as const;

test('a saved language wins over the browser languages', () => {
  assert.equal(detectLanguage({ saved: 'de', browserLanguages: ['fr-FR'], supported: ALL }), 'de');
});

test('a saved language that is not supported is ignored', () => {
  assert.equal(detectLanguage({ saved: 'ru', browserLanguages: ['it-IT'], supported: ALL }), 'it');
  assert.equal(detectLanguage({ saved: 'zh-Hant', browserLanguages: [], supported: ALL }), 'en');
});

test('the first browser language whose primary subtag is supported is used', () => {
  assert.equal(detectLanguage({ browserLanguages: ['ru-RU', 'fr-CA', 'de'], supported: ALL }), 'fr');
  assert.equal(detectLanguage({ browserLanguages: ['ja-JP'], supported: ALL }), 'ja');
  assert.equal(detectLanguage({ browserLanguages: ['ES'], supported: ALL }), 'es');
});

test('every zh-* browser language maps to Simplified Chinese', () => {
  for (const tag of ['zh', 'zh-CN', 'zh-TW', 'zh-HK', 'zh-Hant', 'zh-Hans-SG']) {
    assert.equal(detectLanguage({ browserLanguages: [tag], supported: ALL }), 'zh-Hans', tag);
  }
});

test('English is the fallback when nothing matches', () => {
  assert.equal(detectLanguage({ browserLanguages: ['ru', 'ko'], supported: ALL }), 'en');
  assert.equal(detectLanguage({ browserLanguages: [], supported: ALL }), 'en');
});

test('only supported languages are chosen: with English alone, everything falls back to it', () => {
  assert.equal(detectLanguage({ browserLanguages: ['it-IT', 'zh-CN'], supported: ['en'] }), 'en');
});

test('malformed browser entries are skipped', () => {
  assert.equal(detectLanguage({ browserLanguages: ['', '*', 'it'], supported: ALL }), 'it');
});
