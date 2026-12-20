// The curator's tools (docs/factory-patches.md, Production): turn a chosen, hand-edited Variation into a factory content
// file, and validate the whole set. Everything takes the content directory and the bundle file as arguments.
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { PatchJson } from '@otomancer/schema';
import { runNative } from '../../scripts/lib/render.ts';
import { bundleOrder, bundledSlugs, checkEntry, formatReport, isSlug, levelPatch, loadFactorySet, loudnessProblem, parseFactorySet, setReport, syncBundle } from './factorySet.ts';
import type { FactoryFile, FactorySet, Measure, SetReport } from './factorySet.ts';

export interface Locations {
  /** `content/`. */
  readonly content: string;
  /** `web/src/factory/factory.ts`. */
  readonly bundle: string;
}

/** The integrated loudness of the render tool on the standard loudness test signal. */
export const renderLufs: Measure = (patch) => {
  const report = runNative(patch).report;
  if (!report) throw new Error('the render tool gave no report');
  return report.lufs;
};

const slotsPath = (at: Locations) => join(at.content, 'factory-set.json');
const factoryPath = (at: Locations, slug: string) => join(at.content, 'factory', `${slug}.json`);
export const readSet = (at: Locations): FactorySet => loadFactorySet(pathToFileURL(slotsPath(at)));

export function readFactoryFiles(at: Locations): Map<string, FactoryFile> {
  const dir = join(at.content, 'factory');
  const files = new Map<string, FactoryFile>();
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) files.set(basename(f, '.json'), JSON.parse(readFileSync(join(dir, f), 'utf8')) as FactoryFile);
  return files;
}

/** Rewrites `factory.ts` to bundle Init and every slot that has a file, in slot order. */
export function sync(at: Locations): void {
  writeFileSync(at.bundle, syncBundle(readFileSync(at.bundle, 'utf8'), bundleOrder(readSet(at), readFactoryFiles(at))));
}

export interface AddOptions {
  readonly slot: number;
  /** A run's `patches/<id>.json`, or a copy of it the curator edited by hand. */
  readonly from: string;
  readonly slug: string;
  /** Replace a slug already recorded for the slot (its old file is removed). */
  readonly force?: boolean;
  /** Test seam; the render tool by default. */
  readonly measure?: Measure;
}

export type AddResult = { readonly ok: true; readonly file: string; readonly lufs: number | null } | { readonly ok: false; readonly problems: readonly string[] };

/** Writes every file next to its target first and renames them last, so a failure part-way leaves the content as it was. */
function writeAll(writes: readonly { path: string; text: string }[], removes: readonly string[]): void {
  const temps = writes.map((w) => ({ ...w, temp: `${w.path}.tmp-${process.pid}` }));
  try {
    for (const w of temps) writeFileSync(w.temp, w.text);
  } catch (e) {
    for (const w of temps) rmSync(w.temp, { force: true });
    throw e;
  }
  for (const w of temps) renameSync(w.temp, w.path);
  for (const path of removes) rmSync(path, { force: true });
}

/**
 * Makes `content/factory/<slug>.json` from a chosen Variation, and records the slug for the slot (marked to be frozen on
 * release). The Patch is levelled with `voice.level` only. Every check, the levelling and the new bundle are done before
 * anything is written; nothing is written unless all of them pass.
 */
export function add(at: Locations, options: AddOptions): AddResult {
  const set = readSet(at);
  const slot = set.slots.find((s) => s.slot === options.slot);
  if (!slot) return { ok: false, problems: [`no slot ${options.slot}: the slots are 1-24`] };
  if (slot.fewShot) return { ok: false, problems: [`slot ${slot.slot} is a few-shot Patch: changing it bumps contractVersion, so it is not added here`] };
  if (slot.prompt === undefined) return { ok: false, problems: [`slot ${slot.slot} has no Prompt in content/factory-set.json`] };
  if (!isSlug(options.slug)) return { ok: false, problems: [`"${options.slug}" is not a slug (lowercase words joined by hyphens)`] };
  const owner = set.slots.find((s) => s.slug === options.slug);
  if (options.slug === 'init' || (owner && owner.slot !== slot.slot)) return { ok: false, problems: [`the slug "${options.slug}" is already taken`] };
  const replaced = slot.slug && slot.slug !== options.slug ? slot.slug : null;
  if (replaced && !options.force) {
    return { ok: false, problems: [`slot ${slot.slot} already has the slug "${replaced}", which is frozen on release; --force replaces it (before release only)`] };
  }

  const source = JSON.parse(readFileSync(options.from, 'utf8')) as { patch?: PatchJson; provenance?: { explanation?: string } };
  if (!source.patch) return { ok: false, problems: [`${options.from} has no "patch": it must be a Patch with provenance`] };
  const measure = options.measure ?? renderLufs;
  const files = readFactoryFiles(at);
  if (replaced) files.delete(replaced);
  const draft: FactoryFile = {
    id: `factory:${options.slug}`,
    patch: source.patch,
    provenance: { prompt: slot.prompt, ...(source.provenance?.explanation !== undefined ? { explanation: source.provenance.explanation } : {}) },
  };
  const otherNames = [...files.entries()].filter(([s]) => s !== options.slug).map(([, f]) => f.patch.name);
  const problems = checkEntry(slot, draft, { otherNames });
  if (problems.length > 0) return { ok: false, problems };

  let levelled: PatchJson;
  let lufs: number | null;
  try {
    levelled = levelPatch(draft.patch, measure);
    lufs = measure(levelled);
  } catch (e) {
    return { ok: false, problems: [(e as Error).message] };
  }
  const loud = loudnessProblem(lufs);
  if (loud) return { ok: false, problems: [loud] };

  // Everything that can fail, before the first write: the new slot table and the new bundle.
  const raw = JSON.parse(readFileSync(slotsPath(at), 'utf8')) as { slots: { slot: number; slug: string | null; freezeOnRelease?: boolean }[] };
  const entry = raw.slots.find((s) => s.slot === slot.slot)!;
  entry.slug = options.slug;
  entry.freezeOnRelease = true;
  files.set(options.slug, { ...draft, patch: levelled });
  let bundle: string;
  try {
    bundle = syncBundle(readFileSync(at.bundle, 'utf8'), bundleOrder(parseFactorySet(raw as { setVersion: number; slots: never[] }), files));
  } catch (e) {
    return { ok: false, problems: [(e as Error).message] };
  }
  const file = factoryPath(at, options.slug);
  try {
    writeAll(
      [
        { path: file, text: `${JSON.stringify(files.get(options.slug), null, 2)}\n` },
        { path: slotsPath(at), text: `${JSON.stringify(raw, null, 2)}\n` },
        { path: at.bundle, text: bundle },
      ],
      replaced ? [factoryPath(at, replaced)] : [],
    );
  } catch (e) {
    return { ok: false, problems: [`could not write: ${(e as Error).message}`] };
  }
  return { ok: true, file, lufs };
}

/** The whole set against the checks of the factory (24 slots + Init), as a report. `measure: null` skips the renders. */
export function check(at: Locations, measure: Measure | null = renderLufs): SetReport {
  return setReport(readSet(at), readFactoryFiles(at), {
    ...(measure ? { measure } : {}),
    ...(existsSync(at.bundle) ? { bundled: bundledSlugs(readFileSync(at.bundle, 'utf8')) } : {}),
  });
}

export { formatReport };
