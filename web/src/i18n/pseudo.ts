// The pseudo-locale `en-XA` (docs/localization.md, Layout): English with accented letters, 40 % longer, in
// brackets. It exposes unextracted strings and overflow. Development builds only; the caller decides that.

import type { CompiledLanguage, Language } from './languages.ts';

export const PSEUDO_LANGUAGE = 'en-XA';

/** The language whose messages are compiled for a UI language: the pseudo-locale is made from English. */
export function sourceLanguageOf(language: Language): CompiledLanguage;
export function sourceLanguageOf(language: string): string;
export function sourceLanguageOf(language: string): string {
  return language === PSEUDO_LANGUAGE ? 'en' : language;
}

const ACCENTS: Record<string, string> = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ð', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'í', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ',
  n: 'ñ', o: 'ö', p: 'þ', q: 'ǫ', r: 'ŕ', s: 'š', t: 'ţ', u: 'ü', v: 'ṽ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ð', E: 'Ë', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Í', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ',
  N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Ǫ', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Ü', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

export function pseudoLocalize(text: string): string {
  if (text === '') return '';
  const accented = Array.from(text, (ch) => ACCENTS[ch] ?? ch).join('');
  const padding = '~'.repeat(Math.ceil(text.length * 0.4));
  return `[${accented}${padding}]`;
}
