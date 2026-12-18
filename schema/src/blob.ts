import { computeLayout } from './layout.ts';
import { stepFieldKey } from './ids.ts';
import type { Definition, FieldSpec } from './types.ts';

export type BlobValue = number | boolean | string;

function scalarOf(spec: FieldSpec, value: BlobValue): number {
  if (spec.type === 'enum') {
    if (typeof value === 'number') return value;
    const index = spec.values.indexOf(String(value));
    if (index < 0) throw new Error(`${spec.id}: ${String(value)} is not one of ${spec.values.join(', ')}`);
    return index;
  }
  if (spec.type === 'bool') return value ? 1 : 0;
  return Number(value);
}

/**
 * Encodes the flat binary Patch (the layout from `computeLayout`, little-endian) with the schema defaults.
 * `overrides` replaces single fields by their layout path (`oscA.octave`, `macros[0].value`, ...);
 * a path that is not in the layout, or an enum name that does not exist, throws.
 * This is the engine's transport format only: validation and clamping of user data happen elsewhere.
 */
export function encodePatchBlob(def: Definition, overrides: Readonly<Record<string, BlobValue>> = {}): ArrayBuffer {
  const layout = computeLayout(def);
  const buffer = new ArrayBuffer(layout.size);
  const view = new DataView(buffer);
  const paths = new Set(layout.fields.map((f) => f.path));
  for (const path of Object.keys(overrides)) if (!paths.has(path)) throw new Error(`unknown Patch field: ${path}`);

  const paramById = new Map(def.params.map((p) => [p.id, p]));
  const patternField = (id: string) => def.pattern.fields.find((f) => f.id === id) as FieldSpec | undefined;
  const stepField = (name: string) => def.pattern.stepFields.find((f) => stepFieldKey(f.id) === name);

  const defaultOf = (path: string): number => {
    if (path === 'schemaVersion') return def.schemaVersion;
    if (path === 'tempo') return def.tempo.default;
    const param = paramById.get(path);
    if (param) return scalarOf(param, param.default);
    if (/^macros\[\d+\]\.targets\[\d+\]\.param$/.test(path)) return -1;
    if (path.startsWith('macros[')) return 0; // value, targetCount, target amounts
    if (path === 'pattern.chordLength' || path === 'pattern.stepCount') return 1;
    const chord = /^pattern\.chord\[(\d+)\]$/.exec(path);
    if (chord) return Number(chord[1]) < def.pattern.chord.default.length ? def.pattern.chord.default[Number(chord[1])]! : 0;
    const step = /^pattern\.steps\[(\d+)\]\.(\w+)$/.exec(path);
    if (step) {
      const spec = stepField(step[2]!);
      return spec && Number(step[1]) < def.pattern.steps.defaultCount ? spec.default : 0;
    }
    const field = patternField(path);
    if (field) return scalarOf(field, (field as { default: BlobValue }).default);
    throw new Error(`no default for Patch field: ${path}`);
  };

  const specOf = (path: string): FieldSpec | undefined => paramById.get(path) ?? patternField(path);

  for (const f of layout.fields) {
    const override = overrides[f.path];
    let value: number;
    if (override === undefined) value = defaultOf(f.path);
    else {
      const spec = specOf(f.path);
      value = spec ? scalarOf(spec, override) : Number(override);
    }
    if (f.scalar === 'int32') view.setInt32(f.offset, value, true);
    else view.setFloat32(f.offset, value, true);
  }
  return buffer;
}
