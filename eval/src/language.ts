// The language rule (docs/testing.md, Language rule): `franc` identifies the language of the Explanation, and for ja
// and zh the Patch name and Macro names are checked by script.
import { franc } from 'franc';

/** UI-language code -> ISO 639-3, the seven the identifier chooses between. */
const CODES: Readonly<Record<string, string>> = { en: 'eng', it: 'ita', fr: 'fra', es: 'spa', de: 'deu', ja: 'jpn', 'zh-Hans': 'cmn' };

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HAN = /\p{Script=Han}/u;

/** Japanese uses kana or kanji; Chinese uses han and no kana. Other languages share the Latin script: no check. */
function inScript(language: string, text: string): boolean {
  if (language === 'ja') return KANA.test(text) || HAN.test(text);
  if (language === 'zh-Hans') return HAN.test(text) && !KANA.test(text);
  return true;
}

export interface LanguageCheck {
  readonly pass: boolean;
  /** The UI-language code the Explanation was identified as, or `und`. */
  readonly identified: string;
  readonly scriptOk: boolean;
}

export function checkLanguage(language: string, texts: { readonly name: string; readonly macroNames: readonly string[]; readonly explanation: string }): LanguageCheck {
  const code = franc(texts.explanation, { only: Object.values(CODES) });
  const identified = Object.keys(CODES).find((k) => CODES[k] === code) ?? 'und';
  const scriptOk = [texts.name, ...texts.macroNames].every((t) => inScript(language, t));
  return { pass: identified === language && scriptOk, identified, scriptOk };
}
