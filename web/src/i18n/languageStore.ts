// The active UI language. Framework-free so it can be tested on its own; `i18n.svelte.ts` mirrors it into a Svelte
// `$state`. Switching is always in place: Paraglide's `setLocale` is only ever called with `reload: false`,
// because a reload would close the AudioContext (docs/localization.md, Detection and switching).

import { sourceLanguageOf } from './pseudo.ts';

export type SetLocale = (locale: string, options: { reload: false }) => unknown;

export interface LanguageStoreOptions {
  initial: string;
  /** The languages the user can switch to in this build. */
  available: readonly string[];
  setLocale: SetLocale;
}

export interface LanguageStore {
  readonly current: string;
  readonly available: readonly string[];
  /** Switches the language. False, with nothing changed, if it is not available. */
  set(language: string): boolean;
  subscribe(listener: (language: string) => void): () => void;
}

export function createLanguageStore({ initial, available, setLocale }: LanguageStoreOptions): LanguageStore {
  if (!available.includes(initial)) throw new Error(`language "${initial}" is not available`);
  let current = initial;
  const listeners = new Set<(language: string) => void>();
  setLocale(sourceLanguageOf(current), { reload: false });

  return {
    get current() {
      return current;
    },
    available,
    set(language) {
      if (!available.includes(language)) return false;
      if (language === current) return true;
      current = language;
      setLocale(sourceLanguageOf(language), { reload: false });
      for (const listener of [...listeners]) listener(language);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
