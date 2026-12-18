import { stepFieldKey } from './ids.ts';
import type { Definition } from './types.ts';

export type Scalar = 'int32' | 'float32';

export interface LayoutField {
  readonly path: string;
  readonly scalar: Scalar;
  /** Byte offset from the start of the blob. */
  readonly offset: number;
}

export interface Layout {
  readonly schemaVersion: number;
  /** Total size in bytes. Every field is 4 bytes wide. */
  readonly size: number;
  readonly fields: readonly LayoutField[];
}

/**
 * The flat binary Patch: little-endian, int32/float32 only, fixed-capacity arrays padded with a stored length.
 * Order: schemaVersion, tempo, Engine parameters (by numeric id), Macros, Pattern.
 * Enum values are stored as their index in the definition, booleans as 0/1, an unused Macro target as param -1.
 */
// String fields (the Patch name, Macro names) are intentionally outside this float32/int32 blob: they are UI/library data.
export function computeLayout(def: Definition): Layout {
  const fields: LayoutField[] = [];
  const add = (path: string, scalar: Scalar) => fields.push({ path, scalar, offset: fields.length * 4 });

  add('schemaVersion', 'int32');
  add('tempo', 'float32');
  for (const p of def.params) add(p.id, p.type === 'float' ? 'float32' : 'int32');
  for (let m = 0; m < def.macros.count; m++) {
    add(`macros[${m}].value`, 'float32');
    add(`macros[${m}].targetCount`, 'int32');
    for (let t = 0; t < def.macros.maxTargets; t++) {
      add(`macros[${m}].targets[${t}].param`, 'int32');
      add(`macros[${m}].targets[${t}].amount`, 'float32');
    }
  }
  add('pattern.mode', 'int32');
  add('pattern.root', 'int32');
  add('pattern.chordLength', 'int32');
  for (let c = 0; c < def.pattern.chord.maxLength; c++) add(`pattern.chord[${c}]`, 'int32');
  add('pattern.order', 'int32');
  add('pattern.octaves', 'int32');
  add('pattern.division', 'int32');
  add('pattern.swing', 'float32');
  add('pattern.stepCount', 'int32');
  for (let s = 0; s < def.pattern.steps.maxLength; s++) {
    for (const f of def.pattern.stepFields) {
      const name = stepFieldKey(f.id);
      add(`pattern.steps[${s}].${name}`, f.type === 'float' ? 'float32' : 'int32');
    }
  }
  return { schemaVersion: def.schemaVersion, size: fields.length * 4, fields };
}
