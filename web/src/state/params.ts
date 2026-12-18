// Reading and writing Engine parameters by dotted id on an immutable Patch, and converting values for the core.
import type { ParamSpec, PatchJson } from '@llm-synth/schema';

/** A parameter's value in the JSON Patch: a number, an enum name or a boolean. */
export type ParamValue = number | string | boolean;

/** `fx.delay.time` -> ['fx', 'delay', 'time']; `mod[2].amount` -> ['mod', 2, 'amount']. */
function keysOf(id: string): (string | number)[] {
  return id.split('.').flatMap((part) => {
    const m = /^(\w+)\[(\d+)\]$/.exec(part);
    return m ? [m[1]!, Number(m[2])] : [part];
  });
}

export function paramValue(patch: PatchJson, id: string): ParamValue {
  let node: any = patch.engine; // eslint-disable-line @typescript-eslint/no-explicit-any
  for (const key of keysOf(id)) node = node?.[key];
  return node as ParamValue;
}

/** A new Patch with one parameter changed. Only the objects on the path are copied; the rest is shared. */
export function withParam(patch: PatchJson, id: string, value: ParamValue): PatchJson {
  const keys = keysOf(id);
  const set = (node: any, depth: number): any => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const key = keys[depth]!;
    const copy = Array.isArray(node) ? [...node] : { ...node };
    copy[key] = depth === keys.length - 1 ? value : set(node[key], depth + 1);
    return copy;
  };
  return { ...patch, engine: set(patch.engine, 0) };
}

/** Clamps (floats), rounds and clamps (ints), and checks enums and booleans. `undefined`: not a value for this parameter. */
export function normalizeValue(spec: ParamSpec, value: unknown): ParamValue | undefined {
  switch (spec.type) {
    case 'float':
    case 'int': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
      const v = spec.type === 'int' ? Math.round(value) : value;
      return Math.min(spec.max, Math.max(spec.min, v));
    }
    case 'enum':
      return typeof value === 'string' && spec.values.includes(value) ? value : undefined;
    case 'bool':
      return typeof value === 'boolean' ? value : undefined;
  }
}

/** What the core takes: the number itself, an enum's index, a boolean as 0 or 1. */
export function toEngineValue(spec: ParamSpec, value: ParamValue): number {
  if (spec.type === 'enum') return spec.values.indexOf(value as string);
  if (spec.type === 'bool') return value ? 1 : 0;
  return value as number;
}

/** The inverse of `toEngineValue`: what the core reports, in the parameter's own terms. */
export function fromEngineValue(spec: ParamSpec, raw: number): ParamValue {
  if (spec.type === 'enum') return spec.values[raw] ?? raw;
  if (spec.type === 'bool') return raw !== 0;
  return raw;
}

/**
 * Whether the effective value reported by the core differs from the base value. Floats are compared with a
 * tolerance of 0.01 % of the range, which absorbs float32 rounding. No status yet (`undefined`): nothing differs.
 */
export function effectiveDiffers(spec: ParamSpec, base: ParamValue, effective: number | undefined): boolean {
  if (effective === undefined) return false;
  const b = toEngineValue(spec, base);
  if (spec.type !== 'float') return b !== effective;
  return Math.abs(b - effective) > (spec.max - spec.min) * 1e-4;
}
