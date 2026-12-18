import { normalizedToReal, realToNormalized } from '../curves.ts';
import type { Definition, NumberSpec } from '../types.ts';

export const FIXTURE_POSITIONS = [0, 0.1, 0.125, 0.25, 0.37, 0.5, 0.625, 0.75, 0.9, 1];

/** Every numeric field the Patch has, in one list: Engine parameters, tempo, Pattern and step fields. */
export function numericFields(def: Definition): NumberSpec[] {
  const fields: NumberSpec[] = [];
  for (const p of def.params) if (p.type === 'float' || p.type === 'int') fields.push(p);
  fields.push(def.tempo);
  for (const f of def.pattern.fields) if (f.type === 'float' || f.type === 'int') fields.push(f);
  fields.push(...def.pattern.stepFields);
  return fields;
}

const fmt = (n: number) => Number(n.toPrecision(9)).toString();

/**
 * Fixture for the native mapping test: one line per (field, position) with the TS result of
 * normalizedToReal and of the inverse. `id curve min max x real back`, positions are float32-exact.
 * The first line is `lines <n>`, the number of data lines that follow, so a truncated fixture is detected.
 */
export function emitMappingFixture(def: Definition): string {
  const lines: string[] = [];
  for (const f of numericFields(def)) {
    for (const pos of FIXTURE_POSITIONS) {
      const x = Math.fround(pos);
      const real = normalizedToReal(f, x);
      const back = realToNormalized(f, Math.fround(real));
      lines.push([f.id, f.curve, fmt(f.min), fmt(f.max), fmt(x), fmt(Math.fround(real)), fmt(back)].join(' '));
    }
  }
  return [`lines ${lines.length}`, ...lines].join('\n') + '\n';
}
