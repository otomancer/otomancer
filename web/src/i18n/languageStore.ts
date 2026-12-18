// The active UI language. Framework-free so it can be tested on its own; `i18n.svelte.ts` mirrors it into a Svelte
// `$state`. Switching is always in place: Paraglide's `setLocale` is only ever called with `reload: false`,
// because a reload would close the AudioContext (docs/localization.md, Detection and switching).

export type SetLocale<L extends string> = (language: L, options: { reload: false }) => unknown;

export interface LanguageStoreOptions<L extends string> {
  initial: L;
  /** The languages the user can switch to in this build. */
  available: readonly L[];
  setLocale: SetLocale<L>;
}

export interface LanguageStore<L extends string> {
  readonly current: L;
  readonly available: readonly L[];
  /** Switches the language. False, with nothing changed, if it is not available. */
  set(language: string): boolean;
  subscribe(listener: (language: L) => void): () => void;
}

export function createLanguageStore<L extends string = string>({ initial, available, setLocale }: LanguageStoreOptions<L>): LanguageStore<L> {
  if (!available.includes(initial)) throw new Error(`language "${initial}" is not available`);
  let current = initial;
  const listeners = new Set<(language: L) => void>();
  setLocale(current, { reload: false });

  return {
    get current() {
      return current;
    },
    available,
    set(requested) {
      const language = available.find((l) => l === requested);
      if (language === undefined) return false;
      if (language === current) return true;
      current = language;
      setLocale(language, { reload: false });
      for (const listener of [...listeners]) listener(language);
      return true;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
