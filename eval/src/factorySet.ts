// The factory set: the 24 slots of docs/factory-patches.md (The set) in `content/factory-set.json`, and the 20 Prompts
// of the factory batch, which the harness runs as evaluation run 0.
import { readFileSync } from 'node:fs';
import { LOUDNESS_TARGET_LUFS, LOUDNESS_TOLERANCE_LU } from '../../scripts/lib/render.ts';
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { validatePatch } from '../../web/src/validation/validate.ts';
import type { EvalPrompt, PromptSet } from './promptSet.ts';

export const CONTENT_DIR = new URL('../../content/', import.meta.url);

export type PatternMode = 'arp' | 'sequence' | 'drone';

export interface Slot {
  readonly slot: number;
  readonly family: string;
  /** The binding brief. */
  readonly brief: string;
  /** The Pattern the table asks for; `null` is `mode: off`. */
  readonly pattern: PatternMode | null;
  /** One of the 4 few-shot Patches, its Prompt is the few-shot one, not a batch Prompt. */
  readonly fewShot?: boolean;
  /** `null` until a Patch is added for the slot. Frozen on release. */
  readonly slug: string | null;
  /** Set with the slug: from the release on, the slug and the sound under it must not change (Content files, Stability). */
  readonly freezeOnRelease?: boolean;
  /** The curated Prompt of a batch slot. */
  readonly prompt?: string;
}

export interface FactorySet {
  readonly setVersion: number;
  readonly slots: readonly Slot[];
  /** The 20 batch Prompts as a Prompt set for the harness (run 0). */
  batchPromptSet(): PromptSet;
}

export const slotId = (slot: number): string => `slot-${String(slot).padStart(2, '0')}`;

export function parseFactorySet(json: { setVersion: number; slots: Slot[] }): FactorySet {
  const slots = json.slots;
  return {
    setVersion: json.setVersion,
    slots,
    batchPromptSet: () => ({
      promptSetVersion: json.setVersion,
      prompts: slots
        .filter((s) => !s.fewShot)
        .map((s): EvalPrompt => {
          if (s.prompt === undefined) throw new Error(`slot ${s.slot} has no Prompt`);
          return { id: slotId(s.slot), category: 'english', language: 'en', family: s.family, text: s.prompt };
        }),
    }),
  };
}

export function loadFactorySet(url: URL = new URL('factory-set.json', CONTENT_DIR)): FactorySet {
  return parseFactorySet(JSON.parse(readFileSync(url, 'utf8')) as { setVersion: number; slots: Slot[] });
}

// ---- The curator's checks -------------------------------------------------------------------------------------------

/** One file of `content/factory/`: the "Patch with provenance" shape of a Library export, with the slug's id. */
export interface FactoryFile {
  id: string;
  patch: PatchJson;
  provenance?: { prompt?: string; explanation?: string };
}

/** The render tool's integrated loudness of a Patch on the standard test signal; `null` is silence. */
export type Measure = (patch: PatchJson) => number | null;

const LEVEL_TARGET = LOUDNESS_TARGET_LUFS;
const LEVEL_TOLERANCE = LOUDNESS_TOLERANCE_LU;
/** Levelling stops this close to the target, tighter than the tolerance. */
const LEVEL_AIM = 0.3;
const LEVEL_ATTEMPTS = 5;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const isSlug = (text: string): boolean => SLUG.test(text);
export const sentenceCount = (text: string): number => text.split(/[.!?…]+(?:\s+|$)/).filter((s) => s.trim() !== '').length;

export interface CheckContext {
  /** The names of every other factory Patch, Init included. */
  readonly otherNames: readonly string[];
}

/**
 * What is wrong with a Patch as the factory entry of `slot` (docs/factory-patches.md): an empty list is a pass.
 * Loudness is measured by the render tool, not here ({@link loudnessProblem}).
 */
export function checkEntry(slot: Slot, file: FactoryFile, context: CheckContext): string[] {
  const problems: string[] = [];
  if (!file.id.startsWith('factory:') || !isSlug(file.id.slice('factory:'.length))) problems.push(`the id "${file.id}" is not factory:<slug>`);
  const result = validatePatch(definition, file.patch, 'import');
  if (!result.ok) return [...problems, ...result.errors.map((e) => `invalid: ${e.path}: ${e.reason}`)];
  if (result.report.length > 0) problems.push(`needs ${result.report.length} correction(s) under the factory rules (reject, never repair)`);
  const patch = result.patch;

  const name = patch.name.trim();
  const nameWords = name.split(/\s+/).filter(Boolean).length;
  if (nameWords < 1 || nameWords > 3) problems.push(`the name "${name}" has ${nameWords} words, it needs 1-3`);
  if (context.otherNames.some((n) => n.trim().toLowerCase() === name.toLowerCase())) problems.push(`the name "${name}" is not unique in the set`);

  if (patch.macros.length !== 4) problems.push(`${patch.macros.length} Macros, it needs 4`);
  patch.macros.forEach((m, i) => {
    if (typeof m.name !== 'string' || m.name.trim() === '') problems.push(`Macro ${i + 1} has no name`);
    if (!Array.isArray(m.targets) || m.targets.length === 0) problems.push(`Macro ${i + 1} has no targets`);
  });

  const mode = patch.pattern?.mode ?? 'off';
  const wanted = slot.pattern ?? 'off';
  if (mode !== wanted) problems.push(`Pattern mode is ${mode}, the table says ${wanted}`);

  const { prompt, explanation } = file.provenance ?? {};
  if (!prompt?.trim()) problems.push('no Prompt in the provenance');
  else if (slot.prompt !== undefined && prompt !== slot.prompt) problems.push('the provenance Prompt is not the slot Prompt');
  if (!explanation?.trim()) problems.push('no Explanation in the provenance');
  else {
    const sentences = sentenceCount(explanation);
    if (sentences < 2 || sentences > 4) problems.push(`the Explanation has ${sentences} sentences, it needs 2-4`);
    // The Writing rules: it names the Macros.
    for (const m of patch.macros) {
      if (typeof m.name === 'string' && m.name.trim() !== '' && !explanation.toLowerCase().includes(m.name.trim().toLowerCase())) problems.push(`the Explanation does not name the Macro "${m.name.trim()}"`);
    }
  }
  return problems;
}

export const loudnessProblem = (lufs: number | null): string | null =>
  lufs === null
    ? 'silent: nothing to measure'
    : Math.abs(lufs - LEVEL_TARGET) > LEVEL_TOLERANCE
      ? `${lufs.toFixed(2)} LUFS, the reference is ${LEVEL_TARGET} +- ${LEVEL_TOLERANCE}`
      : null;

/**
 * Brings a Patch to the loudness reference with `voice.level` only: nothing else is touched. `measure` is the render
 * tool's integrated loudness on the standard test signal. Throws when the range of the parameter is not enough.
 */
export function levelPatch(patch: PatchJson, measure: Measure): PatchJson {
  const spec = definition.params.find((p) => p.id === 'voice.level');
  if (!spec || !('min' in spec)) throw new Error('the schema has no voice.level range');
  let current = structuredClone(patch);
  for (let attempt = 0; attempt < LEVEL_ATTEMPTS; attempt++) {
    const lufs = measure(current);
    if (lufs === null) throw new Error('the Patch renders silent: it cannot be levelled');
    const error = LEVEL_TARGET - lufs;
    if (Math.abs(error) <= LEVEL_AIM) return current;
    const level: number = current.engine.voice.level;
    const next = Math.round(Math.min(spec.max, Math.max(spec.min, level + error)) * 10) / 10;
    if (next === level) throw new Error(`voice.level is at its limit (${level} dB) and the Patch is ${lufs.toFixed(1)} LUFS`);
    current = structuredClone(current);
    current.engine.voice.level = next;
  }
  const lufs = measure(current);
  if (lufs !== null && Math.abs(lufs - LEVEL_TARGET) <= LEVEL_TOLERANCE) return current;
  throw new Error('voice.level did not bring the Patch to the loudness reference');
}

// ---- The set report -------------------------------------------------------------------------------------------------

export interface SlotRow {
  readonly slot: number;
  readonly brief: string;
  readonly slug: string | null;
  readonly status: 'ok' | 'missing' | 'invalid';
  readonly problems: readonly string[];
}

export interface SetReport {
  readonly rows: readonly SlotRow[];
  /** Init, then problems that belong to no slot: stray files, a file missing from the bundle. */
  readonly general: readonly string[];
  readonly ok: boolean;
  readonly missing: readonly number[];
}

/**
 * Validates the whole set: Init plus the 24 slots. A slot without a Patch is `missing`, not an error in itself;
 * `ok` is true only when nothing is missing and nothing is wrong.
 */
export function setReport(
  set: FactorySet,
  files: ReadonlyMap<string, FactoryFile>,
  options: { measure?: Measure; bundled?: readonly string[] } = {},
): SetReport {
  const general: string[] = [];
  const init = files.get('init');
  if (!init) general.push('init is missing');
  else if (init.provenance !== undefined) general.push('init must have no Prompt and no Explanation');
  else {
    const r = validatePatch(definition, init.patch, 'import');
    if (!r.ok || r.report.length > 0) general.push('init does not validate');
  }
  const known = new Set(['init', ...set.slots.flatMap((s) => (s.slug ? [s.slug] : []))]);
  for (const slug of files.keys()) if (!known.has(slug)) general.push(`content/factory/${slug}.json belongs to no slot: record it with pnpm factory:add`);
  if (options.bundled) {
    const wanted = ['init', ...bundleOrder(set, files)];
    if (wanted.join() !== options.bundled.join()) general.push('web/src/factory/factory.ts does not bundle exactly the files of content/factory in slot order: run pnpm factory:sync');
  }
  const names = (except: string) => [...files.entries()].filter(([slug]) => slug !== except).map(([, f]) => f.patch.name);
  const rows = set.slots.map((slot): SlotRow => {
    const file = slot.slug ? files.get(slot.slug) : undefined;
    if (!slot.slug || !file) return { slot: slot.slot, brief: slot.brief, slug: slot.slug, status: 'missing', problems: slot.slug ? [`content/factory/${slot.slug}.json is missing`] : [] };
    const problems = checkEntry(slot, file, { otherNames: names(slot.slug) });
    if (slot.freezeOnRelease !== true) problems.push('the slug is not marked freezeOnRelease in content/factory-set.json');
    if (options.measure && problems.length === 0) {
      const p = loudnessProblem(options.measure(file.patch));
      if (p) problems.push(p);
    }
    return { slot: slot.slot, brief: slot.brief, slug: slot.slug, status: problems.length > 0 ? 'invalid' : 'ok', problems };
  });
  const missing = rows.filter((r) => r.status === 'missing').map((r) => r.slot);
  return { rows, general, missing, ok: general.length === 0 && rows.every((r) => r.status === 'ok') };
}

export function formatReport(report: SetReport): string {
  const lines = report.rows.map((r) => `${r.status === 'ok' ? 'ok     ' : r.status === 'missing' ? 'MISSING' : 'INVALID'} ${String(r.slot).padStart(2)} ${r.brief}${r.slug ? ` [${r.slug}]` : ''}${r.problems.map((p) => `\n          - ${p}`).join('')}`);
  const have = report.rows.filter((r) => r.status === 'ok').length;
  return [
    ...report.general.map((g) => `PROBLEM ${g}`),
    ...lines,
    '',
    `${have} of ${report.rows.length} slots ready${report.missing.length > 0 ? `; still missing: ${report.missing.join(', ')}` : ''}.`,
    report.ok ? 'The factory set is complete.' : 'The factory set is NOT complete.',
  ].join('\n');
}

// ---- The bundle in web/src/factory/factory.ts -----------------------------------------------------------------------

/** The slugs the bundle holds after Init: the slots that have a file, in slot order. */
export const bundleOrder = (set: FactorySet, files: ReadonlyMap<string, unknown>): string[] => set.slots.flatMap((s) => (s.slug && files.has(s.slug) ? [s.slug] : []));

const IMPORTS = /\/\/ factory-imports:start\n[\s\S]*?\/\/ factory-imports:end/;
const ASSET = /\/\/ factory-asset:start\n[\s\S]*?\/\/ factory-asset:end/;

/** `factory.ts` with its import list and asset array regenerated: Init first, then the slots in order. */
export function syncBundle(source: string, slugs: readonly string[]): string {
  const all = ['init', ...slugs];
  // Named by position: a slug is not always an identifier (3d-pad, class), and two slugs can fold into one (x-1, x1).
  const ident = (i: number) => (i === 0 ? 'initEntry' : `entry${i}`);
  const imports = all.map((s, i) => `import ${ident(i)} from '../../../content/factory/${s}.json' with { type: 'json' };`);
  const names = all.map((_, i) => ident(i));
  if (!IMPORTS.test(source) || !ASSET.test(source)) throw new Error('factory.ts has lost its factory-imports / factory-asset markers');
  return source
    .replace(IMPORTS, `// factory-imports:start\n${imports.join('\n')}\n// factory-imports:end`)
    .replace(ASSET, `// factory-asset:start\nexport const factoryAsset: readonly AssetEntry[] = [${names.join(', ')}];\n// factory-asset:end`);
}

/** The files `factory.ts` bundles, in order, read back from its import list. */
export function bundledSlugs(source: string): string[] {
  return [...source.matchAll(/content\/factory\/([a-z0-9-]+)\.json/g)].map((m) => m[1]!);
}
