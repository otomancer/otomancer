// The language types and the list of languages a build offers. Type-only imports from the compiled messages keep
// this module loadable without them.

import type { locales } from '../paraglide/runtime.js';
import { PSEUDO_LANGUAGE } from './pseudo.ts';

/** A language whose messages are compiled in. */
export type CompiledLanguage = (typeof locales)[number];

/** A UI language: a compiled one, or the pseudo-locale (development builds only). */
export type Language = CompiledLanguage | typeof PSEUDO_LANGUAGE;

/** A Paraglide message function, as `translate` and `t` call it. */
export type MessageFunction<I> = (inputs: I, options?: { locale?: CompiledLanguage }) => string;

/** The languages a build offers; the pseudo-locale only when `pseudo` is enabled. */
export function availableLanguages(compiled: readonly CompiledLanguage[], pseudo: boolean): readonly Language[] {
  return pseudo ? [...compiled, PSEUDO_LANGUAGE] : [...compiled];
}
