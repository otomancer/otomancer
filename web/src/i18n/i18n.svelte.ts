// The Svelte side of localization: the active UI language as a `$state`, and `t`, which passes it explicitly to
// every message function so components re-render in place when it changes (docs/localization.md, Message
// mechanism). If this ever fails to re-render in place, the fallback is a hand-rolled catalogue, never a reload.

import { locales, setLocale } from '../paraglide/runtime.js';
import { browserEnvironment, initialLanguage } from './browser.ts';
import { createLanguageStore } from './languageStore.ts';
import { formatDate, formatNumber } from './format.ts';
import { availableLanguages } from './languages.ts';
import type { Language, MessageFunction } from './languages.ts';
import { PSEUDO_LANGUAGE, pseudoLocalize, sourceLanguageOf } from './pseudo.ts';
import { saveLanguage } from './settings.ts';
import { translate } from './translate.ts';

// The one place that decides whether the pseudo-locale exists: development builds only. `import.meta.env.DEV` is a
// build-time constant, so a production bundle contains neither the language nor its transform.
const pseudo = import.meta.env.DEV ? pseudoLocalize : null;
const available = availableLanguages(locales, pseudo !== null);

const env = browserEnvironment();

const store = createLanguageStore<Language>({
  initial: initialLanguage(available, env) as Language,
  available,
  setLocale: (language, options) => setLocale(sourceLanguageOf(language), options),
});

const setHtmlLang = (language: Language) => {
  if (typeof document !== 'undefined') document.documentElement.lang = language;
};

let current = $state(store.current);
setHtmlLang(store.current);
store.subscribe((language) => {
  current = language;
  setHtmlLang(language);
  if (env.storage !== null) saveLanguage(env.storage, language);
});

export const i18n = {
  /** The active UI language. Reading it in a component makes the component follow language switches. */
  get language() {
    return current;
  },
  available,
  /** Whether a language is the pseudo-locale, which the selector names differently. */
  isPseudo: (language: Language) => pseudo !== null && language === PSEUDO_LANGUAGE,
  /** Switches the UI language in place: no reload, no re-mount, the engine is untouched. */
  setLanguage: (language: string) => store.set(language),
};

/** A message in the active language: `t(m.app_title)`, `t(m.engine_failed, { error })`. */
export function t<I extends Record<string, unknown>>(message: MessageFunction<I>, ...args: {} extends I ? [inputs?: I] : [inputs: I]): string {
  return translate(message, (args[0] ?? {}) as I, current, { pseudo });
}

/** Number and date formatting in the active UI language. */
export const fmt = {
  number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, current, options),
  date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => formatDate(value, current, options),
};
