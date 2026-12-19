// The curator's tools (docs/factory-patches.md, Production): turn a chosen, hand-edited Variation into a factory content
// file, and validate the whole set. Everything takes the content directory and the bundle file as arguments.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { PatchJson } from '@llm-synth/schema';
import { runNative } from '../../scripts/lib/render.ts';
import { bundledSlugs, checkEntry, formatReport, isSlug, levelPatch, loudnessProblem, setReport, syncBundle } from './factorySet.ts';
import type { FactoryFile, FactorySet, SetReport } from './factorySet.ts';
import { parseFactorySet } from './factorySet.ts';

export interface Locations {
  /** `content/`. */
  readonly content: string;
  /** `web/src/factory/factory.ts`. */
  readonly bundle: string;
}

/** The integrated loudness of the render tool on the standard loudness test signal. */
export const renderLufs = (patch: PatchJson): number | null => {
  const report = runNative(patch).report;
  if (!report) throw new Error('the render tool gave no report');
  return report.lufs;
};

const slotsPath = (at: Locations) => join(at.content, 'factory-set.json');
export const readSet = (at: Locations): FactorySet => parseFactorySet(JSON.parse(readFileSync(slotsPath(at), 'utf8')));

export function readFactoryFiles(at: Locations): Map<string, FactoryFile> {
  const dir = join(at.content, 'factory');
  const files = new Map<string, FactoryFile>();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) files.set(basename(f, '.json'), JSON.parse(readFileSync(join(dir, f), 'utf8')) as FactoryFile);
  return files;
}

/** Rewrites `factory.ts` to bundle Init and every slot that has a file, in slot order. */
export function sync(at: Locations): void {
  const set = readSet(at);
  const files = readFactoryFiles(at);
  const slugs = set.slots.flatMap((s) => (s.slug && files.has(s.slug) ? [s.slug] : []));
  writeFileSync(at.bundle, syncBundle(readFileSync(at.bundle, 'utf8'), slugs));
}

export interface AddOptions {
  readonly slot: number;
  /** A run's `patches/<id>.json`, or a copy of it the curator edited by hand. */
  readonly from: string;
  readonly slug: string;
  /** Replace a slug already recorded for the slot. */
  readonly force?: boolean;
  /** Test seam; the render tool by default. */
  readonly measure?: (patch: PatchJson) => number | null;
}

export type AddResult = { readonly ok: true; readonly file: string; readonly lufs: number | null } | { readonly ok: false; readonly problems: readonly string[] };

/**
 * Makes `content/factory/<slug>.json` from a chosen Variation, and records the slug for the slot (frozen on release).
 * The Patch is levelled with `voice.level` only. Nothing is written unless every check passes.
 */
export function add(at: Locations, options: AddOptions): AddResult {
  const set = readSet(at);
  const slot = set.slots.find((s) => s.slot === options.slot);
  if (!slot) return { ok: false, problems: [`no slot ${options.slot}: the slots are 1-24`] };
  if (slot.fewShot) return { ok: false, problems: [`slot ${slot.slot} is a few-shot Patch (ticket 29): changing it bumps contractVersion, so it is not added here`] };
  if (!isSlug(options.slug)) return { ok: false, problems: [`"${options.slug}" is not a slug (lowercase words joined by hyphens)`] };
  const owner = set.slots.find((s) => s.slug === options.slug);
  if (options.slug === 'init' || (owner && owner.slot !== slot.slot)) return { ok: false, problems: [`the slug "${options.slug}" is already taken`] };
  if (slot.slug && slot.slug !== options.slug && !options.force) {
    return { ok: false, problems: [`slot ${slot.slot} already has the slug "${slot.slug}", which is frozen on release; --force replaces it (before release only)`] };
  }

  const source = JSON.parse(readFileSync(options.from, 'utf8')) as { patch?: PatchJson; provenance?: { explanation?: string } };
  if (!source.patch) return { ok: false, problems: [`${options.from} has no "patch": it must be a Patch with provenance`] };
  const measure = options.measure ?? renderLufs;
  const files = readFactoryFiles(at);
  const draft: FactoryFile = {
    id: `factory:${options.slug}`,
    patch: source.patch,
    provenance: { prompt: slot.prompt!, ...(source.provenance?.explanation !== undefined ? { explanation: source.provenance.explanation } : {}) },
  };
  const otherNames = [...files.entries()].filter(([s]) => s !== options.slug).map(([, f]) => f.patch.name);
  const problems = checkEntry(slot, draft, { otherNames });
  if (problems.length > 0) return { ok: false, problems };

  let levelled: PatchJson;
  try {
    levelled = levelPatch(draft.patch, measure);
  } catch (e) {
    return { ok: false, problems: [(e as Error).message] };
  }
  const lufs = measure(levelled);
  const loud = loudnessProblem(lufs);
  if (loud) return { ok: false, problems: [loud] };

  const file = join(at.content, 'factory', `${options.slug}.json`);
  writeFileSync(file, `${JSON.stringify({ ...draft, patch: levelled }, null, 2)}\n`);
  const raw = JSON.parse(readFileSync(slotsPath(at), 'utf8')) as { slots: { slot: number; slug: string | null }[] };
  raw.slots.find((s) => s.slot === slot.slot)!.slug = options.slug;
  writeFileSync(slotsPath(at), `${JSON.stringify(raw, null, 2)}\n`);
  sync(at);
  return { ok: true, file, lufs };
}

/** The whole set against the checks of the factory (24 slots + Init), as a report. `measure: null` skips the renders. */
export function check(at: Locations, measure: ((patch: PatchJson) => number | null) | null = renderLufs): SetReport {
  return setReport(readSet(at), readFactoryFiles(at), {
    ...(measure ? { measure } : {}),
    ...(existsSync(at.bundle) ? { bundled: bundledSlugs(readFileSync(at.bundle, 'utf8')) } : {}),
  });
}

export { formatReport };
