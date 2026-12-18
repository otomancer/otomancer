// Editing a Patch's Macros: pure functions on immutable Patches (docs/patch-schema.md, Macros; docs/ui.md, Assigning a
// Macro target). The rules live here: a target is a `float` parameter, unique within its Macro, at most 8 per Macro,
// with a bipolar amount of -100..+100 % of the parameter's normalized range.
import { definition, findParam, normalizedToReal, realToNormalized } from '@llm-synth/schema';
import type { PatchJson } from '@llm-synth/schema';
import type { ParamValue } from './params.ts';

export const MACRO_MAX_TARGETS = definition.macros.maxTargets;
export const MACRO_NAME_MAX = definition.macros.nameLength.max;
const { min: AMOUNT_MIN, max: AMOUNT_MAX } = definition.macros.amount;

/** Why an assignment was not made: the parameter is not a float, the Macro has 8 targets, or there is no such Macro. */
export type MacroRefusal = 'not-float' | 'full' | 'no-macro';
export type AssignResult = { readonly patch: PatchJson } | { readonly refused: MacroRefusal };

// `PatchJson.macros` is loosely typed; this is the shape the validated Patch has.
interface Target {
  readonly param: string;
  readonly amount: number;
}
interface Macro {
  readonly name: string;
  readonly value: number;
  readonly targets: readonly Target[];
}

const clampAmount = (amount: number) => Math.min(AMOUNT_MAX, Math.max(AMOUNT_MIN, amount));
const tidy = (amount: number) => Math.round(clampAmount(amount) * 100) / 100;

function withMacro(patch: PatchJson, index: number, change: (macro: Macro) => Macro): PatchJson {
  return { ...patch, macros: patch.macros.map((m: Macro, i: number) => (i === index ? change(m) : m)) };
}

export function renameMacro(patch: PatchJson, index: number, name: string): PatchJson {
  const macro: Macro | undefined = patch.macros[index];
  if (!macro) return patch;
  const cut = [...name].slice(0, MACRO_NAME_MAX).join('');
  return cut === macro.name ? patch : withMacro(patch, index, (m) => ({ ...m, name: cut }));
}

/** Sets the amount of an existing target. It never adds one; a number that is not finite changes nothing. */
export function setTargetAmount(patch: PatchJson, index: number, param: string, amount: number): PatchJson {
  const macro: Macro | undefined = patch.macros[index];
  if (!macro || !Number.isFinite(amount) || !macro.targets.some((t) => t.param === param)) return patch;
  const next = tidy(amount);
  if (macro.targets.find((t) => t.param === param)!.amount === next) return patch;
  return withMacro(patch, index, (m) => ({ ...m, targets: m.targets.map((t) => (t.param === param ? { ...t, amount: next } : t)) }));
}

export function removeTarget(patch: PatchJson, index: number, param: string): PatchJson {
  const macro: Macro | undefined = patch.macros[index];
  if (!macro || !macro.targets.some((t) => t.param === param)) return patch;
  return withMacro(patch, index, (m) => ({ ...m, targets: m.targets.filter((t) => t.param !== param) }));
}

/**
 * Arm-and-move assignment: the parameter was moved from `base` to `moved`, and that movement becomes the Macro's offset
 * at position 1 (the engine base is not touched). A parameter the Macro already targets has its amount replaced. A
 * movement that ends where it began adds no target.
 */
export function assignOffset(patch: PatchJson, index: number, param: string, moved: ParamValue, base: ParamValue): AssignResult {
  const macro: Macro | undefined = patch.macros[index];
  if (!macro) return { refused: 'no-macro' };
  const spec = definition.params.find((p) => p.id === param);
  if (!spec || spec.type !== 'float') return { refused: 'not-float' };
  const exists = macro.targets.some((t) => t.param === param);
  if (!exists && macro.targets.length >= MACRO_MAX_TARGETS) return { refused: 'full' };
  if (typeof moved !== 'number' || typeof base !== 'number' || !Number.isFinite(moved) || !Number.isFinite(base)) return { patch };
  const amount = tidy((realToNormalized(spec, moved) - realToNormalized(spec, base)) * 100);
  if (exists) return { patch: setTargetAmount(patch, index, param, amount) };
  if (amount === 0) return { patch };
  const target: Target = { param, amount };
  return { patch: withMacro(patch, index, (m) => ({ ...m, targets: [...m.targets, target] })) };
}

/** What the parameter would be at Macro position 1 with `amount`, in real units (a hint for the editor; the core does the real work). */
export function offsetValueAtFull(param: string, base: number, amount: number): number {
  const spec = findParam(param);
  if (spec.type !== 'float') return base;
  return normalizedToReal(spec, Math.min(1, Math.max(0, realToNormalized(spec, base) + amount / 100)));
}
