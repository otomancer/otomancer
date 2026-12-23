// Refinement, app side ([Generation contract v1, Refinement](../../../docs/generation-contract.md#refinement)): what is
// sent for a Patch, what is restored when the LLM changed Macros or the Pattern without saying so, and what changed
// (before -> after) for the card.
import type { Definition, PatchJson } from '@otomancer/schema';
import type { Provenance } from '../library/entry.ts';
import { paramValue } from '../state/params.ts';
import type { ParamValue } from '../state/params.ts';
import type { Correction } from '../validation/validate.ts';
import type { RefinementInput } from './compose.ts';

/** The Patch being refined and what is known of where it came from. */
export interface RefineSource {
  /** The Library entry the Patch is (an unsaved edit is not one). */
  readonly entryId: string | null;
  /** The label name the user sees, after any rename. */
  readonly name: string;
  /** The live Patch: its Macro positions are kept. */
  readonly patch: PatchJson;
  /** The entry's Provenance; empty for a Patch with none (an unsaved edit, a Capture's own, an import without it). */
  readonly provenance: Provenance;
  /** The Macro names the user sees, when they are not the Patch's own (a factory Patch in the UI language). */
  readonly macroNames?: readonly string[];
}

/**
 * What is sent: the Patch under the label name and the Macro names shown; the text chain only when the Provenance has a
 * Prompt or an Image reading (the image itself is never sent again). A Capture has no Prompt of its own (it has two parents), so its parents' Prompts are never sent.
 */
export function refinementInput(source: RefineSource): RefinementInput {
  const names = source.macroNames;
  const patch: PatchJson = {
    ...source.patch,
    name: source.name,
    macros: source.patch.macros.map((m, i) => ({ ...m, name: names?.[i] !== undefined && names[i] !== '' ? names[i]! : m.name })),
  };
  const { prompt, imageReading, refinements } = source.provenance;
  const hasPrompt = prompt !== undefined && prompt !== '';
  const hasReading = imageReading !== undefined && imageReading !== '';
  if (!hasPrompt && !hasReading) return { patch, name: source.name };
  return { patch, name: source.name, chain: { ...(hasPrompt ? { prompt } : {}), ...(hasReading ? { imageReading } : {}), refinements: refinements ?? [] } };
}

/**
 * The Provenance chain of a Variation of this Refinement: the Prompt (when there is one) and the instructions so far. The
 * Image reading is carried over by the caller. A Provenance with neither a Prompt nor a reading has no chain to continue.
 */
export function chainAfter(source: RefineSource, instruction: string): { prompt?: string; refinements: string[] } {
  const { prompt, imageReading, refinements } = source.provenance;
  const hasPrompt = prompt !== undefined && prompt !== '';
  const continues = hasPrompt || (imageReading !== undefined && imageReading !== '');
  return { ...(hasPrompt ? { prompt } : {}), refinements: [...(continues ? (refinements ?? []) : []), instruction] };
}

/** Two Patterns are the same when equal, or when both are `off` (their hidden fields do not sound). */
const samePattern = (a: PatchJson, b: PatchJson): boolean => (a.pattern.mode === 'off' && b.pattern.mode === 'off') || JSON.stringify(a.pattern) === JSON.stringify(b.pattern);

const macroShape = (p: PatchJson) => JSON.stringify(p.macros.map((m) => ({ name: m.name, targets: m.targets })));

export interface Restored {
  readonly patch: PatchJson;
  readonly restored: readonly Correction[];
}

/**
 * Macro positions come from the live Patch, always. Macros and the Pattern that changed without being declared go back
 * to what was sent, and each restore is noted ("restored", path `macros` or `pattern`) for the validation report. Two
 * Patterns that are both `off` are the same, however their hidden fields differ.
 */
export function restoreUndeclared(base: PatchJson, candidate: PatchJson, declared: { readonly changesMacros: boolean; readonly changesPattern: boolean }): Restored {
  const restored: Correction[] = [];
  // A malformed answer is for `validation` to reject, not for this to repair.
  if (!Array.isArray(candidate.macros) || candidate.pattern === null || typeof candidate.pattern !== 'object') return { patch: candidate, restored };
  let patch: PatchJson = { ...candidate, macros: candidate.macros.map((m, i) => ({ ...m, value: base.macros[i]?.value ?? 0 })) };
  if (!declared.changesMacros) {
    if (macroShape(patch) !== macroShape(base)) restored.push({ kind: 'restored', path: 'macros', from: null, to: null });
    patch = { ...patch, macros: base.macros };
  }
  if (!declared.changesPattern) {
    if (!samePattern(patch, base)) restored.push({ kind: 'restored', path: 'pattern', from: null, to: null });
    patch = { ...patch, pattern: base.pattern };
  }
  return { patch, restored };
}

/** One parameter that differs between the Patch refined and the result. */
export interface ParamChange {
  /** The dotted id (`filter.cutoff`), or `tempo`. */
  readonly id: string;
  readonly before: ParamValue;
  readonly after: ParamValue;
}

export interface Changes {
  readonly params: readonly ParamChange[];
  readonly macros: boolean;
  readonly pattern: boolean;
}

/** What the Refinement changed, computed by the app. Macro positions are performance controls and do not count. */
export function diffPatches(def: Definition, before: PatchJson, after: PatchJson): Changes {
  const params: ParamChange[] = [];
  if (before.tempo !== after.tempo) params.push({ id: 'tempo', before: before.tempo, after: after.tempo });
  for (const p of def.params) {
    const a = paramValue(before, p.id);
    const b = paramValue(after, p.id);
    if (a !== b) params.push({ id: p.id, before: a, after: b });
  }
  return { params, macros: macroShape(before) !== macroShape(after), pattern: !samePattern(before, after) };
}
