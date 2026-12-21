// The Plugin's settings ([Plugin MIDI and settings](../../../docs/plugin-midi.md)): one file in the per-user folder, kept by the
// native side and shared by every instance, so this only reads it before the page starts and writes the whole object back when the
// page changes a setting. The page keeps it in memory as the same `KeyValueStorage` the web app's settings use, so `loadSettings` and
// `updateSettings` work on it unchanged. It also carries MIDI learn: the native side hears the controller, the page decides.
import { SETTINGS_KEY } from '../settings/settings.ts';
import type { KeyValueStorage } from '../settings/settings.ts';
import type { PluginBridge } from './pluginBridge.ts';

type SettingsObject = Readonly<Record<string, unknown>>;

export interface PluginSettings {
  readonly storage: KeyValueStorage;
  /** Calls `listener` when another instance or process changed the settings; `storage` already holds them. */
  onChanged(listener: () => void): () => void;
  readonly learn: {
    /** Arms learn for a target (0-3 the Macros, 4 the Morph position) on the native side, or cancels it (null). */
    arm(target: number | null): void;
    /** The CC that arrived while learn was armed. `reserved` ones cannot be learned. */
    onLearned(listener: (target: number, cc: number, reserved: boolean) => void): () => void;
  };
}

const isObject = (value: unknown): value is SettingsObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Asks the instance for the settings (the window just opened) and resolves, with what it holds, as the page's settings storage. */
export function openPluginSettings(bridge: PluginBridge): Promise<PluginSettings> {
  let text: string | null = null;
  let nextId = 1;
  const changed = new Set<() => void>();
  const learned = new Set<(target: number, cc: number, reserved: boolean) => void>();
  const adopt = (value: SettingsObject | null | undefined) => {
    text = isObject(value) ? JSON.stringify(value) : null;
  };

  const settings: PluginSettings = {
    storage: {
      getItem: (key) => (key === SETTINGS_KEY ? text : null),
      setItem(key, value) {
        if (key !== SETTINGS_KEY) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(value);
        } catch {
          return;
        }
        if (!isObject(parsed)) return;
        text = value; // in force at once, whatever the instance answers
        bridge.send({ t: 'settings', id: nextId++, op: 'put', value: parsed });
      },
    },
    onChanged(listener) {
      changed.add(listener);
      return () => changed.delete(listener);
    },
    learn: {
      arm: (target) => bridge.send({ t: 'learn', target }),
      onLearned(listener) {
        learned.add(listener);
        return () => learned.delete(listener);
      },
    },
  };

  return new Promise((resolve) => {
    const id = nextId++;
    let ready = false;
    bridge.onMessage((m) => {
      if (m.t === 'settingsResult' && m.id === id && !ready) {
        ready = true;
        if (m.ok) adopt(m.value);
        resolve(settings);
      } else if (m.t === 'settingsChanged') {
        adopt(m.value);
        for (const l of [...changed]) l();
      } else if (m.t === 'learned') {
        for (const l of [...learned]) l(m.target, m.cc, m.reserved);
      }
    });
    bridge.send({ t: 'settings', id, op: 'get' });
  });
}
