// Editing a Patch's Tempo and Pattern: pure functions on immutable Patches (docs/patch-schema.md, Tempo and Pattern).
// The ranges come from the schema definition, so the rules cannot drift from the core's clamping.
import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';

export type PatternField = 'mode' | 'root' | 'order' | 'octaves' | 'division' | 'swing';
/** The four lanes of the step editor. */
export type Lane = 'velocity' | 'gate' | 'probability' | 'offset';

export const PATTERN_MODES = definition.enums.patternModes;
export const PATTERN_ORDERS = definition.enums.patternOrders;
const fieldSpec = (id: string) => definition.pattern.fields.find((f) => f.id === `pattern.${id}`)!;
/** Pattern divisions: `1/32` ... `1/1`, the first entries of the Divisions list. */
export const PATTERN_DIVISIONS: readonly string[] = (fieldSpec('division') as { values: readonly string[] }).values;

export const TEMPO_MIN = definition.tempo.min;
export const TEMPO_MAX = definition.tempo.max;
export const STEP_MAX = definition.pattern.steps.maxLength;
export const CHORD_MAX = definition.pattern.chord.maxLength;
const { itemMin: CHORD_ITEM_MIN, itemMax: CHORD_ITEM_MAX } = definition.pattern.chord;

export const LANES: readonly Lane[] = ['velocity', 'gate', 'probability', 'offset'];
const laneSpec = (lane: Lane) => definition.pattern.stepFields.find((f) => f.id === `steps[k].${lane}`)! as { min: number; max: number; default: number };
export const laneRange = (lane: Lane) => {
  const { min, max } = laneSpec(lane);
  return { min, max, int: lane === 'offset' };
};

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function setTempo(patch: PatchJson, bpm: number): PatchJson {
  if (typeof bpm !== 'number' || !Number.isFinite(bpm)) return patch;
  const tempo = clamp(bpm, TEMPO_MIN, TEMPO_MAX);
  return tempo === patch.tempo ? patch : { ...patch, tempo };
}

export function setPatternField(patch: PatchJson, field: PatternField, value: unknown): PatchJson {
  const spec = fieldSpec(field) as { type: string; min?: number; max?: number; values?: readonly string[] };
  let next: string | number;
  if (spec.type === 'enum') {
    if (typeof value !== 'string' || !spec.values!.includes(value)) return patch;
    next = value;
  } else {
    if (typeof value !== 'number' || !Number.isFinite(value)) return patch;
    next = clamp(spec.type === 'int' ? Math.round(value) : value, spec.min!, spec.max!);
  }
  return next === patch.pattern[field] ? patch : { ...patch, pattern: { ...patch.pattern, [field]: next } };
}

const withChord = (patch: PatchJson, chord: number[]): PatchJson => ({ ...patch, pattern: { ...patch.pattern, chord } });

/** Sets one interval, clamped to 0..24. Refused (the same Patch) when another interval already has that value. */
export function setChordInterval(patch: PatchJson, index: number, value: number): PatchJson {
  const chord: number[] = patch.pattern.chord;
  if (!(index >= 0 && index < chord.length) || typeof value !== 'number' || !Number.isFinite(value)) return patch;
  const v = clamp(Math.round(value), CHORD_ITEM_MIN, CHORD_ITEM_MAX);
  if (v === chord[index] || chord.some((c, i) => i !== index && c === v)) return patch;
  return withChord(patch, chord.map((c, i) => (i === index ? v : c)));
}

/** Adds the smallest unused interval above the highest one (or the smallest unused one); at most 6. */
export function addChordInterval(patch: PatchJson): PatchJson {
  const chord: number[] = patch.pattern.chord;
  if (chord.length >= CHORD_MAX) return patch;
  const top = Math.max(...chord);
  const free = (v: number) => !chord.includes(v);
  let v = top + 1;
  while (v <= CHORD_ITEM_MAX && !free(v)) v++;
  if (v > CHORD_ITEM_MAX) for (v = CHORD_ITEM_MIN; !free(v); v++);
  return withChord(patch, [...chord, v]);
}

/** Removes an interval; the last one cannot be removed. */
export function removeChordInterval(patch: PatchJson, index: number): PatchJson {
  const chord: number[] = patch.pattern.chord;
  if (chord.length <= 1 || !(index >= 0 && index < chord.length)) return patch;
  return withChord(patch, chord.filter((_, i) => i !== index));
}

const defaultStep = () => Object.fromEntries(LANES.map((lane) => [lane, laneSpec(lane).default]));

/** Sets the Pattern length (1..16): shrinking keeps the first steps, growing appends default steps. */
export function setStepCount(patch: PatchJson, count: number): PatchJson {
  if (typeof count !== 'number' || !Number.isFinite(count)) return patch;
  const n = clamp(Math.round(count), 1, STEP_MAX);
  const steps: unknown[] = patch.pattern.steps;
  if (n === steps.length) return patch;
  const next = n < steps.length ? steps.slice(0, n) : [...steps, ...Array.from({ length: n - steps.length }, defaultStep)];
  return { ...patch, pattern: { ...patch.pattern, steps: next } };
}

export function setStepValue(patch: PatchJson, step: number, lane: Lane, value: number): PatchJson {
  const steps: Record<string, number>[] = patch.pattern.steps;
  if (!(step >= 0 && step < steps.length) || typeof value !== 'number' || !Number.isFinite(value)) return patch;
  const { min, max, int } = laneRange(lane);
  const v = clamp(int ? Math.round(value) : value, min, max);
  if (steps[step]![lane] === v) return patch;
  return { ...patch, pattern: { ...patch.pattern, steps: steps.map((s, i) => (i === step ? { ...s, [lane]: v } : s)) } };
}
