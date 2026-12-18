// The language setting inside the app settings object (docs/architecture.md, Settings): one versioned JSON
// object in `localStorage`, never part of Patch export. Only the language is read and written here; other keys
// that later tickets add are left alone.

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SETTINGS_KEY = 'llm-synth.settings';
const VERSION = 1;

function read(storage: KeyValueStorage): Record<string, unknown> | null {
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function loadSavedLanguage(storage: KeyValueStorage): string | null {
  const language = read(storage)?.language;
  return typeof language === 'string' ? language : null;
}

export function saveLanguage(storage: KeyValueStorage, language: string): void {
  try {
    storage.setItem(SETTINGS_KEY, JSON.stringify({ ...read(storage), version: VERSION, language }));
  } catch {
    // Storage may be unavailable (private mode, quota); the language still applies for this session.
  }
}
