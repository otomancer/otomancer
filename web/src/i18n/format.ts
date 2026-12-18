// Numbers and dates in the UI language (docs/localization.md, Numbers, dates and units). JSON, export files and
// share URLs never go through here: they always use `.`.

import { sourceLanguageOf } from './pseudo.ts';

/** The BCP 47 tag Intl should use for a UI language. The pseudo-locale formats like English. */
export const intlLocaleOf = sourceLanguageOf;

export function formatNumber(value: number, language: string, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(intlLocaleOf(language), options).format(value);
}

export function formatDate(value: Date | number, language: string, options?: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(intlLocaleOf(language), options).format(value);
}

/**
 * Reads what a user typed into a numeric field. Both `.` and `,` are accepted as the decimal separator, in any UI
 * language. Anything that is not a plain decimal number (grouping separators, exponents, text) gives `null`.
 */
export function parseDecimal(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+([.,]\d*)?|[.,]\d+)$/.test(trimmed)) return null;
  const value = Number(trimmed.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}
