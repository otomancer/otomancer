// The language setting, a slice of the app settings object (src/settings/settings.ts).
import { loadSettings, updateSettings } from '../settings/settings.ts';
import type { KeyValueStorage } from '../settings/settings.ts';

export type { KeyValueStorage };
export { SETTINGS_KEY } from '../settings/settings.ts';

export function loadSavedLanguage(storage: KeyValueStorage): string | null {
  return loadSettings(storage).language ?? null;
}

export function saveLanguage(storage: KeyValueStorage, language: string): void {
  updateSettings(storage, { language });
}
