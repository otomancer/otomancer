import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pseudoLocalize } from '../src/i18n/pseudo.ts';

test('the text is wrapped in brackets', () => {
  const out = pseudoLocalize('Save');
  assert.ok(out.startsWith('[') && out.endsWith(']'), out);
});

test('letters become accented letters, so unextracted strings stand out', () => {
  const out = pseudoLocalize('Engine ready');
  assert.ok(!/[a-zA-Z]/.test(out.slice(1, -1).replace(/[~]/g, '')), out);
  assert.ok(out.includes('Ë'), out);
});

test('the string grows by at least 40 percent', () => {
  for (const text of ['Save', 'Engine ready', 'Click a key. A click lower on the key plays harder.']) {
    assert.ok(pseudoLocalize(text).length >= Math.ceil(text.length * 1.4), text);
  }
});

test('digits, spaces and punctuation are kept', () => {
  const out = pseudoLocalize('Note 60: C4!');
  assert.ok(out.includes('60') && out.includes(': ') && out.includes('!'), out);
});

test('an empty string stays empty', () => {
  assert.equal(pseudoLocalize(''), '');
});
