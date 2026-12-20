// The level correction on the LLM path ([Test and evaluation strategy, Loudness window](../../../docs/testing.md#loudness-window-where-it-is-enforced)):
// a Variation that lands outside −18 LUFS ± 6 on the standard loudness test signal gets `voice.level` moved towards
// −18 LUFS, nothing else touched, and the change is one entry in the validation report. Applied to every Variation of a
// Generation and to a Refinement's result; never to a Patch the user loads, edits or imports.
//
// Pure: `measure` is injected (the app measures with the WASM core, the evaluation with the same function), so the
// rules are tested without audio. A failed or silent measurement leaves the Patch as it is.
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import type { Correction } from '../validation/validate.ts';
import type { Measurement } from './measure.ts';

export const LEVEL_TARGET_LUFS = -18;
/** The window for LLM output: −18 ± 6 LUFS. */
export const LEVEL_WINDOW_LU = 6;
/** The correction never raises a Patch past this true peak, so the "no clipping" check cannot regress. */
export const LEVEL_PEAK_CAP_DBTP = -1;

export const inWindow = (lufs: number | null): boolean => lufs !== null && Math.abs(lufs - LEVEL_TARGET_LUFS) <= LEVEL_WINDOW_LU;

/** The measurement of a Patch on the standard test signal, or `null` when it failed (the Patch is then left alone). */
export type Measure = (patch: PatchJson) => Promise<Measurement | null>;

export interface LevelResult {
  readonly patch: PatchJson;
  /** The report entry, or `null` when the Patch was left as it is (in the window, silent, or not measurable). */
  readonly correction: Correction | null;
}

const range = (): { min: number; max: number } => {
  const spec = definition.params.find((p) => p.id === 'voice.level');
  if (!spec || !('min' in spec)) throw new Error('the schema has no voice.level range');
  return { min: spec.min, max: spec.max };
};

/**
 * One measurement, one change of `voice.level`, one measurement to report what it came to: never a loop. When
 * `voice.level` cannot go as far as needed it goes as far as it can and the entry says the Patch is still outside.
 */
export async function correctLevel(patch: PatchJson, measure: Measure): Promise<LevelResult> {
  const left = { patch, correction: null };
  let before: Measurement | null;
  try {
    before = await measure(patch);
  } catch {
    return left;
  }
  if (before === null || before.lufs === null || inWindow(before.lufs)) return left;

  const need = LEVEL_TARGET_LUFS - before.lufs;
  // Raising is capped by the true peak; lowering is not.
  const gain = need > 0 && before.truePeakDbtp !== null ? Math.min(need, Math.max(0, LEVEL_PEAK_CAP_DBTP - before.truePeakDbtp)) : need;
  const { min, max } = range();
  const from: number = patch.engine.voice.level;
  const to = Math.round(Math.min(max, Math.max(min, from + gain)) * 10) / 10;
  if (to === from) return { patch, correction: { kind: 'levelled', path: 'engine.voice.level', from: before.lufs, to: before.lufs, level: { from, to } } };

  const next = structuredClone(patch);
  next.engine.voice.level = to;
  let after: Measurement | null;
  try {
    after = await measure(next);
  } catch {
    return left;
  }
  if (after === null || after.lufs === null) return left;
  return { patch: next, correction: { kind: 'levelled', path: 'engine.voice.level', from: before.lufs, to: after.lufs, level: { from, to } } };
}
