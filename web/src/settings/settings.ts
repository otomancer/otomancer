// App settings (docs/architecture.md, Settings): one versioned JSON object in `localStorage`, under its own key,
// separate from the Library and the API keys, and never part of Patch export. Later tickets add their fields here
// (MIDI learn, provider, ...); keys this version does not know are kept when it writes.

import { MAX_OCTAVE, MIN_OCTAVE } from '../state/keyMap.ts';
import { sanitizeBindings } from '../state/midiBindings.ts';
import type { MidiBindings } from '../state/midiBindings.ts';
import { PROVIDERS, isProvider } from '../providers/models.ts';
import { sanitizeEndpoints } from '../providers/endpoints.ts';
import type { Endpoint } from '../providers/endpoints.ts';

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
  /** Keep the current tempo when another Patch is loaded (docs/patch-schema.md, Tempo). Absent means off. */
  readonly tempoLock?: boolean;
  /** The computer- and on-screen-keyboard octave offset, −4..+4 (docs/input.md). Absent means 0. */
  readonly octave?: number;
  /** The velocity of computer-keyboard notes, 1..127. Absent means 100. */
  readonly velocity?: number;
  /** Whether on-screen keys show their computer key. Absent means shown. */
  readonly keyLabels?: boolean;
  /** The CC bound to each Macro (null: none), global, keyed by CC alone (docs/input.md). Absent means the defaults, CC 16-19. */
  readonly midiBindings?: MidiBindings;
  /** The preferred MIDI input's id; absent means every device. */
  readonly midiDevice?: string;
  /** The active provider (docs/privacy.md): a first-party one or a saved endpoint's id; absent means the default. */
  readonly provider?: string;
  /** The model chosen per provider or endpoint id; any id is accepted. Absent means the provider's default, if it has one. */
  readonly models?: Readonly<Record<string, string>>;
  /** Saved OpenAI-compatible endpoints; their keys are in `keys`, under the endpoint's id. */
  readonly endpoints?: readonly Endpoint[];
  /** `provider/model` pairs whose provider rejected the schema: they run in unconstrained JSON mode (docs/generation-contract.md, Schema-rejection fallback). */
  readonly unconstrainedModels?: readonly string[];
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
  const tempoLock = stored?.tempoLock;
  const octave = stored?.octave;
  const velocity = stored?.velocity;
  const keyLabels = stored?.keyLabels;
  const midiBindings = stored?.midiBindings;
  const midiDevice = stored?.midiDevice;
  const provider = stored?.provider;
  const endpoints = sanitizeEndpoints(stored?.endpoints);
  const providerIds = [...PROVIDERS, ...endpoints.map((e) => e.id)];
  const models = readModels(stored?.models, providerIds);
  const unconstrainedModels = Array.isArray(stored?.unconstrainedModels) ? [...new Set((stored.unconstrainedModels as unknown[]).filter((x): x is string => typeof x === 'string' && x !== ''))] : [];
  return {
    version: SETTINGS_VERSION,
    ...(typeof language === 'string' ? { language } : {}),
    ...(typeof tempoLock === 'boolean' ? { tempoLock } : {}),
    ...(Number.isInteger(octave) && (octave as number) >= MIN_OCTAVE && (octave as number) <= MAX_OCTAVE ? { octave: octave as number } : {}),
    ...(Number.isInteger(velocity) && (velocity as number) >= 1 && (velocity as number) <= 127 ? { velocity: velocity as number } : {}),
    ...(typeof keyLabels === 'boolean' ? { keyLabels } : {}),
    ...(Array.isArray(midiBindings) ? { midiBindings: sanitizeBindings(midiBindings) } : {}),
    ...(typeof midiDevice === 'string' && midiDevice !== '' ? { midiDevice } : {}),
    ...(isProvider(provider) || endpoints.some((e) => e.id === provider) ? { provider: provider as string } : {}),
    ...(models !== null ? { models } : {}),
    ...(endpoints.length > 0 ? { endpoints } : {}),
    ...(unconstrainedModels.length > 0 ? { unconstrainedModels } : {}),
  };
}

function readModels(value: unknown, providers: readonly string[]): Record<string, string> | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const models: Record<string, string> = {};
  for (const p of providers) {
    const id = (value as Record<string, unknown>)[p];
    if (typeof id === 'string' && id.trim() !== '') models[p] = id.trim();
  }
  return Object.keys(models).length > 0 ? models : null;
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
