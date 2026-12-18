// Language detection (docs/localization.md, Detection and switching): the saved setting, else the first
// `navigator.languages` entry whose primary subtag matches a UI language (`zh-*` is Simplified), else English.

export const FALLBACK_LANGUAGE = 'en';

export interface DetectionInput {
  /** The language saved in Settings, if any. */
  saved?: string | null;
  /** `navigator.languages`. */
  browserLanguages: readonly string[];
  /** The UI languages that exist in this build. */
  supported: readonly string[];
}

/** The UI language a BCP 47 tag from the browser stands for, before checking it is supported. */
function uiLanguageOfBrowserTag(tag: string): string | null {
  const primary = tag.split('-')[0]?.toLowerCase() ?? '';
  if (!/^[a-z]{2,3}$/.test(primary)) return null;
  return primary === 'zh' ? 'zh-Hans' : primary;
}

export function detectLanguage({ saved, browserLanguages, supported }: DetectionInput): string {
  if (saved && supported.includes(saved)) return saved;
  for (const tag of browserLanguages) {
    const language = uiLanguageOfBrowserTag(tag);
    if (language !== null && supported.includes(language)) return language;
  }
  return FALLBACK_LANGUAGE;
}
