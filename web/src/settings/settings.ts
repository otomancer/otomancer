// App settings (docs/architecture.md, Settings): one versioned JSON object in `localStorage`, under its own key,
// separate from the Library and the API keys, and never part of Patch export. Later tickets add their fields here
// (MIDI learn, tempo lock, provider, ...); keys this version does not know are kept when it writes.

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const SETTINGS_KEY = 'llm-synth.settings';
export const SETTINGS_VERSION = 1;

export interface Settings {
  readonly version: typeof SETTINGS_VERSION;
  /** The UI language tag chosen in Settings; absent means "detect". */
  readonly language?: string;
}

type Stored = Record<string, unknown>;

/** The stored object, or null when there is none, it is corrupt, or a newer version wrote it. */
function readStored(storage: KeyValueStorage): Stored | null {
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const version = (parsed as Stored).version;
    if (typeof version === 'number' && version > SETTINGS_VERSION) return null;
    return parsed as Stored;
  } catch {
    return null;
  }
}

export function loadSettings(storage: KeyValueStorage): Settings {
  const stored = readStored(storage);
  const language = stored?.language;
  return { version: SETTINGS_VERSION, ...(typeof language === 'string' ? { language } : {}) };
}

/** Merges `changes` into the stored object. Settings written by a newer version are left alone. */
export function updateSettings(storage: KeyValueStorage, changes: Partial<Omit<Settings, 'version'>>): void {
  try {
    const raw = storage.getItem(SETTINGS_KEY);
    if (raw !== null && readStored(storage) === null && isNewer(raw)) return;
    storage.setItem(SETTINGS_KEY, JSON.stringify({ ...readStored(storage), ...changes, version: SETTINGS_VERSION }));
  } catch {
    // Storage may be unavailable (private mode, quota); the setting still applies for this session.
  }
}

function isNewer(raw: string): boolean {
  try {
    const version = (JSON.parse(raw) as Stored | null)?.version;
    return typeof version === 'number' && version > SETTINGS_VERSION;
  } catch {
    return false;
  }
}
