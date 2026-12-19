// Factory text in the UI language ([Factory Patches v1, Localization of factory text](../../../docs/factory-patches.md)):
// the overlays `content/factory/i18n/<tag>.json` map a slug to its translated name, Macro names, Prompt and
// Explanation. A missing string falls back to English; the sound and the slug are never translated.
import type { FactoryEntry } from './factory.ts';
import { loadFactory } from './factory.ts';
import itOverlay from '../../../content/factory/i18n/it.json' with { type: 'json' };
import frOverlay from '../../../content/factory/i18n/fr.json' with { type: 'json' };
import esOverlay from '../../../content/factory/i18n/es.json' with { type: 'json' };
import deOverlay from '../../../content/factory/i18n/de.json' with { type: 'json' };
import jaOverlay from '../../../content/factory/i18n/ja.json' with { type: 'json' };
import zhHansOverlay from '../../../content/factory/i18n/zh-Hans.json' with { type: 'json' };

export interface FactoryText {
  readonly name?: string;
  /** The names of the 4 Macros, in order. */
  readonly macros?: readonly string[];
  readonly prompt?: string;
  readonly explanation?: string;
}

/** A language's overlay: slug to translated texts. */
export type FactoryOverlay = Readonly<Record<string, FactoryText>>;

export const factoryOverlays: Readonly<Record<string, FactoryOverlay>> = {
  it: itOverlay,
  fr: frOverlay,
  es: esOverlay,
  de: deOverlay,
  ja: jaOverlay,
  'zh-Hans': zhHansOverlay,
};

const slugOf = (id: string): string => id.replace(/^factory:/, '');

/** The factory entries with the overlay's texts in place of the English ones; entries without text are returned as they are. */
export function localizeFactory(entries: readonly FactoryEntry[], overlay: FactoryOverlay): FactoryEntry[] {
  return entries.map((entry) => {
    const text = overlay[slugOf(entry.id)];
    if (!text) return entry;
    const macros = entry.patch.macros.map((m, i) => ({ ...m, name: text.macros?.[i] ?? m.name }));
    const prompt = text.prompt ?? entry.prompt;
    const explanation = text.explanation ?? entry.explanation;
    return {
      id: entry.id,
      patch: { ...entry.patch, name: text.name ?? entry.patch.name, macros },
      ...(prompt !== undefined ? { prompt } : {}),
      ...(explanation !== undefined ? { explanation } : {}),
    };
  });
}

const cache = new Map<string, FactoryEntry[]>();

/**
 * The bundled factory in a UI language. English, and any language without an overlay (the pseudo-locale), is the
 * asset itself. The few-shot Patches have no overlay: they stay English everywhere.
 */
export function localizedFactory(language: string): FactoryEntry[] {
  const overlay = factoryOverlays[language];
  if (!overlay) return loadFactory();
  let entries = cache.get(language);
  if (!entries) cache.set(language, (entries = localizeFactory(loadFactory(), overlay)));
  return entries;
}
