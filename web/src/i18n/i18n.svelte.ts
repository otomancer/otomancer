// The Svelte side of localization: the active UI language as a `$state`, and `t`, which passes it explicitly to
// every message function so components re-render in place when it changes (docs/localization.md, Message
// mechanism). If this ever fails to re-render in place, the fallback is a hand-rolled catalogue, never a reload.

import { locales, setLocale } from '../paraglide/runtime.js';
import { detectLanguage } from './detect.ts';
import { createLanguageStore } from './languageStore.ts';
import { formatDate, formatNumber } from './format.ts';
import { PSEUDO_LANGUAGE } from './pseudo.ts';
import { pseudoLocalize } from './pseudo.ts';
import { loadSavedLanguage, saveLanguage } from './settings.ts';
import { translate } from './translate.ts';

// The pseudo-locale exists in development builds only. `import.meta.env.DEV` is a build-time constant, so a
// production bundle contains neither the language nor its transform.
const pseudo = import.meta.env.DEV ? pseudoLocalize : null;
const available: readonly string[] = import.meta.env.DEV ? [...locales, PSEUDO_LANGUAGE] : [...locales];

const store = createLanguageStore({
  initial: detectLanguage({
    saved: loadSavedLanguage(localStorage),
    browserLanguages: navigator.languages,
    supported: available,
  }),
  available,
  // The store only passes locales that are compiled in (the pseudo-locale is passed as English).
  setLocale: (locale, options) => setLocale(locale as (typeof locales)[number], options),
});

let current = $state(store.current);
document.documentElement.lang = store.current;
store.subscribe((language) => {
  current = language;
  document.documentElement.lang = language;
  saveLanguage(localStorage, language);
});

export const i18n = {
  /** The active UI language. Reading it in a component makes the component follow language switches. */
  get language() {
    return current;
  },
  available,
  /** Switches the UI language in place: no reload, no re-mount, the engine is untouched. */
  setLanguage: (language: string) => store.set(language),
};

type Message<I> = (inputs: I, options?: { locale?: any }) => string;

/** A message in the active language: `t(m.app_title)`, `t(m.engine_failed, { error })`. */
export function t<I extends Record<string, unknown>>(message: Message<I>, ...args: {} extends I ? [inputs?: I] : [inputs: I]): string {
  return translate(message, (args[0] ?? {}) as I, current, { pseudo });
}

/** Number and date formatting in the active UI language. */
export const fmt = {
  number: (value: number, options?: Intl.NumberFormatOptions) => formatNumber(value, current, options),
  date: (value: Date | number, options?: Intl.DateTimeFormatOptions) => formatDate(value, current, options),
};
