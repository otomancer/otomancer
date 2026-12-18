// What the browser tells us at start-up: the saved language and `navigator.languages`. Outside a browser (unit
// tests, SSR) or with storage blocked, both are simply absent.

import { detectLanguage } from './detect.ts';
import type { KeyValueStorage } from './settings.ts';
import { loadSavedLanguage } from './settings.ts';

export interface BrowserEnvironment {
  storage: KeyValueStorage | null;
  browserLanguages: readonly string[];
}

export function browserEnvironment(): BrowserEnvironment {
  let storage: KeyValueStorage | null = null;
  try {
    storage = typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    // Reading `localStorage` can throw when storage is blocked.
  }
  return { storage, browserLanguages: typeof navigator === 'undefined' ? [] : (navigator.languages ?? []) };
}

export function initialLanguage(supported: readonly string[], env: BrowserEnvironment): string {
  return detectLanguage({
    saved: env.storage === null ? null : loadSavedLanguage(env.storage),
    browserLanguages: env.browserLanguages,
    supported,
  });
}
