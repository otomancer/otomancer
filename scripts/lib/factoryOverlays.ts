// The factory overlay check: `content/factory/i18n/<tag>.json` against the factory files
// ([Localization v1, Producing and checking translations](../../docs/localization.md)).
//
// Every factory Patch that exists must have an overlay in every language, except the few-shot set, which stays
// English. Slots that are not made yet have no file and so demand nothing: adding a slug with `pnpm factory:add` is
// what makes the check ask for its overlays.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { definition } from '../../schema/src/index.ts';
import { root } from './render.ts';

/** The translated UI languages: the locales of the inlang project, the one list, without its source language. */
export function overlayLanguages(): string[] {
  const settings = JSON.parse(readFileSync(join(root, 'web/project.inlang/settings.json'), 'utf8')) as { baseLocale: string; locales: string[] };
  return settings.locales.filter((l) => l !== settings.baseLocale);
}

/** What an overlay has to match: the English texts of one factory Patch. */
export interface SlugTexts {
  readonly name: string;
  /** The English Macro names that are not empty. */
  readonly macros: readonly string[];
  readonly prompt?: string;
  readonly explanation?: string;
}

export interface FactoryOverlayInputs {
  readonly languages: readonly string[];
  readonly macroNameLength: { readonly min: number; readonly max: number };
  readonly fewShot: readonly string[];
  readonly slugs: Readonly<Record<string, SlugTexts>>;
  /** Language to overlay (slug to texts); a language without an entry has no file. */
  readonly overlays: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

const FIELDS = new Set(['name', 'macros', 'prompt', 'explanation']);

function checkText(slug: string, english: SlugTexts, text: unknown, limit: { min: number; max: number }): string[] {
  const at = (what: string) => `${slug}: ${what}`;
  if (typeof text !== 'object' || text === null || Array.isArray(text)) return [at('not an object')];
  const t = text as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(t)) if (!FIELDS.has(key)) problems.push(at(`unknown field ${key}`));
  const blank = (v: unknown) => typeof v !== 'string' || v.trim() === '';
  if (blank(t.name)) problems.push(at('empty name'));
  if (english.macros.length === 0) {
    if (t.macros !== undefined) problems.push(at('has Macro names but the Patch has none'));
  } else if (!Array.isArray(t.macros)) {
    problems.push(at('missing macros'));
  } else if (t.macros.length !== english.macros.length) {
    problems.push(at(`needs ${english.macros.length} Macro names, has ${t.macros.length}`));
  } else {
    t.macros.forEach((name, i) => {
      if (blank(name)) problems.push(at(`empty Macro name ${i + 1}`));
      else if ([...(name as string)].length > limit.max) problems.push(at(`Macro name ${i + 1} is ${[...(name as string)].length} characters, the limit is ${limit.max}`));
    });
  }
  for (const key of ['prompt', 'explanation'] as const) {
    if (english[key] === undefined) {
      if (t[key] !== undefined) problems.push(at(`has a ${key} but the Patch has none`));
    } else if (t[key] === undefined) problems.push(at(`missing ${key}`));
    else if (blank(t[key])) problems.push(at(`empty ${key}`));
  }
  return problems;
}

/** The problems of the overlays against the factory set; empty when they are right. */
export function checkFactoryOverlays(input: FactoryOverlayInputs): string[] {
  const problems: string[] = [];
  for (const language of input.languages) {
    const overlay = input.overlays[language];
    if (!overlay) {
      problems.push(`${language}: no overlay file`);
      continue;
    }
    for (const [slug, english] of Object.entries(input.slugs)) {
      const few = input.fewShot.includes(slug);
      if (few) {
        if (slug in overlay) problems.push(`${language}: ${slug} is a few-shot Patch and stays English`);
        continue;
      }
      if (!(slug in overlay)) problems.push(`${language}: no overlay for ${slug}`);
      else problems.push(...checkText(slug, english, overlay[slug], input.macroNameLength).map((p) => `${language}: ${p}`));
    }
    for (const slug of Object.keys(overlay)) if (!(slug in input.slugs)) problems.push(`${language}: overlay for unknown slug ${slug}`);
  }
  return problems;
}

/** The factory files and overlays of the repository, as the check takes them. */
export function loadFactoryInputs(contentDir: string = join(root, 'content')): FactoryOverlayInputs {
  const read = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
  const factoryDir = join(contentDir, 'factory');
  const slugs: Record<string, SlugTexts> = {};
  for (const file of readdirSync(factoryDir).filter((f) => f.endsWith('.json')).sort()) {
    const entry = read(join(factoryDir, file)) as { patch: { name: string; macros: { name: string }[] }; provenance?: { prompt?: string; explanation?: string } };
    slugs[file.slice(0, -'.json'.length)] = {
      name: entry.patch.name,
      macros: entry.patch.macros.map((m) => m.name).filter((n) => n !== ''),
      ...(entry.provenance?.prompt !== undefined ? { prompt: entry.provenance.prompt } : {}),
      ...(entry.provenance?.explanation !== undefined ? { explanation: entry.provenance.explanation } : {}),
    };
  }
  const overlays: Record<string, Record<string, unknown>> = {};
  const languages = overlayLanguages();
  for (const language of languages) {
    const path = join(factoryDir, 'i18n', `${language}.json`);
    if (existsSync(path)) overlays[language] = read(path) as Record<string, unknown>;
  }
  return {
    languages,
    macroNameLength: definition.macros.nameLength,
    fewShot: read(join(contentDir, 'few-shot.json')) as string[],
    slugs,
    overlays,
  };
}
