import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatDate, formatNumber, intlLocaleOf, parseDecimal } from '../src/i18n/format.ts';

test('numbers are formatted in the UI language', () => {
  assert.equal(formatNumber(0.5, 'en'), '0.5');
  assert.equal(formatNumber(0.5, 'it'), '0,5');
  assert.equal(formatNumber(1234.5, 'de', { maximumFractionDigits: 1 }), '1.234,5');
  assert.equal(formatNumber(0.5, 'it', { style: 'unit', unit: 'second', unitDisplay: 'narrow' }).replace(/\s/g, ''), '0,5s');
});

test('dates are formatted in the UI language', () => {
  const day = new Date(Date.UTC(2026, 2, 7, 12));
  const opts = { dateStyle: 'long', timeZone: 'UTC' } as const;
  assert.equal(formatDate(day, 'en', opts), 'March 7, 2026');
  assert.equal(formatDate(day, 'it', opts), '7 marzo 2026');
});

test('the pseudo-locale formats like English', () => {
  assert.equal(intlLocaleOf('en-XA'), 'en');
  assert.equal(intlLocaleOf('it'), 'it');
  assert.equal(formatNumber(0.5, 'en-XA'), '0.5');
});

test('numeric input accepts both . and , as the decimal separator', () => {
  assert.equal(parseDecimal('0.5'), 0.5);
  assert.equal(parseDecimal('0,5'), 0.5);
  assert.equal(parseDecimal(' -12,25 '), -12.25);
  assert.equal(parseDecimal('+3'), 3);
  assert.equal(parseDecimal('.5'), 0.5);
  assert.equal(parseDecimal('7'), 7);
});

test('input that is not a plain number is rejected', () => {
  for (const text of ['', ' ', 'abc', '1,2,3', '1.2.3', '1,2.3', '--1', '1e3', '0x10', '1 2', ',']) {
    assert.equal(parseDecimal(text), null, JSON.stringify(text));
  }
});
