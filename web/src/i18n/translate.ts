// The thin wrapper over Paraglide's message functions: the active language is passed explicitly to every call, so
// a Svelte component that reads it re-renders when it changes.

import { PSEUDO_LANGUAGE, sourceLanguageOf } from './pseudo.ts';

type MessageFunction<I> = (inputs: I, options?: { locale?: any }) => string;

export interface TranslateOptions {
  /**
   * The pseudo-locale transform, which `en-XA` is rendered through. Given in development builds only: a production
   * build passes null, so the transform is not even bundled.
   */
  pseudo: ((text: string) => string) | null;
}

export function translate<I extends Record<string, unknown>>(
  message: MessageFunction<I>,
  inputs: I,
  language: string,
  { pseudo }: TranslateOptions,
): string {
  const text = message(inputs, { locale: sourceLanguageOf(language) });
  return pseudo !== null && language === PSEUDO_LANGUAGE ? pseudo(text) : text;
}
