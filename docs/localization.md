# Localization — v1 (draft)

Status: decided by *Localization in seven languages*. Terms follow `CONTEXT.md`. This document covers how the app ships its UI in seven UI languages: the message mechanism, language detection, terminology, fonts, layout, number formatting, how translations are produced and checked, and what stays in English. Factory text has its own rules in [Factory Patches v1, Localization](factory-patches.md#localization-of-factory-text); the language of what the LLM writes is fixed by [Generation contract v1, Language](generation-contract.md#language).

## UI languages

| Tag | Language | Name in the selector |
|---|---|---|
| `en` | English (source) | English |
| `it` | Italian | Italiano |
| `fr` | French | Français |
| `es` | Spanish | Español |
| `de` | German | Deutsch |
| `ja` | Japanese | 日本語 |
| `zh-Hans` | Chinese, Simplified script | 简体中文 |

- These BCP 47 tags are used everywhere a language is named: message files, factory overlays (`content/factory/i18n/<tag>.json`), settings, tests. *Test and evaluation strategy*'s `zh` means `zh-Hans`.
- Traditional Chinese is not in v1. A browser asking for `zh-TW` or `zh-HK` gets Simplified, and can switch.
- None of the seven is right-to-left; RTL layout is not in v1.

## Detection and switching

- **Order**: the language saved in Settings › Language; else the first entry of `navigator.languages` whose primary subtag matches a UI language (`zh-*` → `zh-Hans`); else English.
- **Selector**: only in Settings › Language. Each language is listed by its own name (table above). No top-bar selector and no first-run step: detection covers first start.
- The choice is an app setting in the settings store ([architecture](architecture.md#settings)).
- `<html lang>` always carries the active UI language.
- **Switching is immediate and never reloads the page.** A reload would close the AudioContext and break the rule that nothing interrupts sound. Only the Svelte UI tree re-renders or re-mounts; the engine, `state`, the running Pattern, held notes, Morph and the Prompt being typed stay as they are.

## Message mechanism

- **Library**: Paraglide JS 3 (inlang message format). Messages compile at build time into typed functions, so there is no runtime parser and nothing conflicts with the strict CSP ([API keys and privacy](privacy.md#site-hardening)). Plurals use `Intl.PluralRules`.
- **Live switching**: the active UI language lives in a Svelte `$state` store. A thin wrapper passes it explicitly (`{ locale }`) to every message function, so Svelte tracks the dependency and re-renders in place: no reload, no re-mount, and open panels, scroll and the composer's text survive. Paraglide's `setLocale` is only ever called with `reload: false`. This is checked on the first localized component during implementation; if the wrapper cannot re-render in place, the fallback is a hand-rolled catalogue (JSON per language, `Intl.PluralRules`, generated key types, own check script), never a reload.
- **Bundle**: all seven languages ship in the one app bundle (UI strings estimated at ~40 KB gzip, to be measured). No per-language lazy loading in v1.
- **Format**: Paraglide's inlang JSON. Placeholders are `{name}`; plurals are variants per CLDR plural category. No hand-written ICU.
- **Where text lives**:

  | Text | Source |
  |---|---|
  | UI strings | `web/messages/<tag>.json`, with `web/project.inlang/` |
  | parameter meanings and group names | `schema/i18n/<tag>.json`, keyed by parameter or group id |
  | factory text | `content/factory/i18n/<tag>.json` ([Factory Patches](factory-patches.md#localization-of-factory-text)) |

  The schema generator turns the parameter overlay into Paraglide messages (`param_filter_cutoff`, …), so one check covers UI and parameters.
- **Plugin**: the inlang message-format plugin is a pinned devDependency of `web` and referenced locally from `project.inlang/settings.json`, so compiling and checking messages needs no network.
- **Pseudo-locale**: `en-XA`, generated from English, in development builds only (see [Layout](#layout)).

## Terminology glossary

- **Rule**: each domain term uses what synth players in that language say. Synth jargon stays as musicians use it (often the English word, katakana in Japanese); ordinary words are translated.
- The glossary is fixed per language **before** any translation is made, and changes only deliberately. Translators (the agent) receive it as context.
- In running UI text domain terms follow the language's own capitalization (Italian: "Salva la patch"); mode names and button labels are capitalized.
- **Italian** (fixed by the owner):

  | Term | Italian |
  |---|---|
  | Prompt | prompt |
  | Patch | patch (feminine: *la patch*) |
  | Engine | motore |
  | Generation | generazione |
  | Macro | macro (feminine: *la macro*) |
  | Pattern | pattern |
  | Tempo | tempo |
  | Note set | note attive |
  | Latch | Latch |
  | Refinement | rifinitura (button "Rifinisci") |
  | Variation | variante |
  | Morph / Morph position | Morph / posizione del Morph |
  | Capture | cattura (button "Cattura") |
  | Explanation | spiegazione |
  | Factory Patch | patch di fabbrica |
  | Library / Library entry | libreria / voce della libreria |
  | Provenance | provenienza |
  | Generate mode / Perform mode | modalità Genera / modalità Suona |

- **French, Spanish, German, Japanese, Simplified Chinese**: drafted by the agent under the same rule at the start of ticket 31, before any translation (machine drafts, not reviewed by a native speaker for v1). They follow what synth players say in each language: English jargon where musicians keep it (prompt, patch, pattern, Latch, Morph), the ordinary word elsewhere, katakana for Japanese loanwords, and 音色 for *patch* in Chinese.

  | Term | French | Spanish | German | Japanese | Simplified Chinese |
  |---|---|---|---|---|---|
  | Prompt | prompt (m.) | prompt (m.) | Prompt (m.) | プロンプト | 提示词 |
  | Patch | patch (m.) | patch (m.) | Patch (m.) | パッチ | 音色 |
  | Engine | moteur | motor | Klangerzeugung | エンジン | 引擎 |
  | Generation | génération | generación | Generierung | 生成 | 生成 |
  | Macro | macro (f.) | macro (f.) | Makro (n.) | マクロ | 宏 |
  | Pattern | pattern (m.) | patrón | Pattern (n.) | パターン | 音型 |
  | Tempo | tempo | tempo | Tempo | テンポ | 速度 |
  | Note set | notes actives | notas activas | aktive Noten | 有効なノート | 当前音符 |
  | Latch | Latch | Latch | Latch | ラッチ | 锁定 |
  | Refinement | affinage (button "Affiner") | refinamiento (button "Refinar") | Verfeinerung (button "Verfeinern") | リファイン (button 「リファイン」) | 精修 (button "精修") |
  | Variation | variante | variación | Variante | バリエーション | 变体 |
  | Morph / Morph position | Morph / position du Morph | Morph / posición del Morph | Morph / Morph-Position | モーフ / モーフ位置 | 变形 / 变形位置 |
  | Capture | capture (button "Capturer") | captura (button "Capturar") | Erfassung (button "Erfassen") | キャプチャー (button 「キャプチャー」) | 捕获 (button "捕获") |
  | Explanation | explication | explicación | Erklärung | 説明 | 说明 |
  | Factory Patch | patch d'usine | patch de fábrica | Werks-Patch | ファクトリーパッチ | 出厂音色 |
  | Library / Library entry | bibliothèque / entrée de la bibliothèque | biblioteca / entrada de la biblioteca | Bibliothek / Bibliothekseintrag | ライブラリー / ライブラリー項目 | 音色库 / 音色库条目 |
  | Provenance | provenance | procedencia | Herkunft | 由来 | 来源 |
  | Generate mode / Perform mode | mode Générer / mode Jouer | modo Generar / modo Tocar | Modus Generieren / Modus Spielen | 生成モード / 演奏モード | 生成模式 / 演奏模式 |

  Not terms of the table: the app's name, ids, enum values and units stay as in every language. The factory Patch *Init* keeps its name in every language (synth jargon, also what the Init Patch is called on other instruments).

## Parameter table

- Parameter ids (`filter.cutoff`), enum values (`up-down`, `poly`, `lp`) and units stay as they are in every UI language: they are the JSON keys and values.
- The **one-line meanings** and the **group names** are translated through a UI-only overlay keyed by parameter id (or group id). The English meanings stay in `schema/`, because they are also the JSON Schema `description`s the LLM receives. CI checks that every overlay covers exactly the schema's ids.
- Search in the table covers the id, the English meaning and the translated meaning.

## Numbers, dates and units

- Values, tempo and dates are shown with `Intl.NumberFormat` and `Intl.DateTimeFormat` in the UI language (Italian "0,5 s").
- Numeric fields accept both `.` and `,` as the decimal separator.
- Units (Hz, ms, s, dB, st, ct, oct, %) are never translated.
- JSON, export files and share URLs always use `.`; they are language-independent.

## Fonts

- **System fonts only for CJK.** Generated names, Macro names and Explanations follow the Prompt's language, so any Japanese or Chinese text can appear in any UI language; a subset of the UI strings cannot cover it, and full CJK fonts weigh several MB. Nothing CJK is bundled.
- The stylesheet gives `:lang(ja)` and `:lang(zh-Hans)` their own system font stacks, so Han characters get Japanese or Chinese glyph forms.
- Generated text inherits the UI language's `lang`; there is no per-element language detection in v1. CJK text inside a non-CJK UI therefore gets whatever glyph forms the system picks — a known, accepted imprecision.
- The Latin UI font is a visual-style decision, not part of this document; per [API keys and privacy](privacy.md#site-hardening) it is self-hosted if not a system font.

## Layout

- German and French are the long cases (+30–40 %); LLM-chosen Macro names can be long in any language.
- Buttons have no fixed text width. Perform-mode controls (Macro names, pads) truncate with an ellipsis and show the full text as a tooltip.
- A **pseudo-locale** (+40 % length, accented characters, brackets around each string) exists in development builds only. It exposes unextracted strings and overflow.
- The Playwright smoke ([Test and evaluation strategy](testing.md)) also runs in `de` and `ja` and fails on text overflowing its control.

## Producing and checking translations

- English is the source. An agent produces the other six, using the glossary. The owner reviews Italian. Native review of French, Spanish, German, Japanese and Chinese does not gate v1; corrections are welcome from the community.
- Whoever changes an English string updates the other six in the same commit. Stale translations are not tracked in v1.
- **CI fails** on: a key missing in any language, an orphan key not in English, a placeholder or plural-category mismatch against English, an invalid message. `@inlang/cli check` covers UI strings and parameter meanings; `pnpm check:i18n` also runs `scripts/check-factory-overlays.ts`, which checks the factory overlays against the factory files: every existing factory slug has an overlay (name, one name per named Macro, Prompt and Explanation where the Patch has them) in each of the six languages, the few-shot Patches have none (they stay English), and no overlay names an unknown slug. Slots not made yet have no file and are no error; `pnpm factory:add` creates one, and the check then fails until its overlays exist. The parameter overlays `schema/i18n/<tag>.json` are checked by the schema generator (exactly the schema's ids) and turned into the `param_*` and `group_*` messages under `schema/generated/messages/`, which `inlang check` reads next to `web/messages/`.
- At runtime a missing message falls back to English.

## What stays in English

- JSON keys, enum values, parameter ids and units.
- The system prompt, the JSON Schema `description`s and the few-shot set ([Factory Patches, Few-shot set](factory-patches.md#few-shot-set)).
- The export format and the share URL.
- Raw provider error text: shown verbatim inside a translated message.
- The image instructions of an image request (like the system prompt). With no Prompt, they name the UI language for the name, Macro names, Explanation and Image reading; the disclosure, the refusal card and the image announcements are UI messages in all seven languages.
- The app's name.
- The documentation and the spec.
