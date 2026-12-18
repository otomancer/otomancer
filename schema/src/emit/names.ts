import type { Definition, FieldSpec } from '../types.ts';

/** `mod[3].source` -> `mod3_source`, `fx.delay.pingPong` -> `fx_delay_pingPong`. */
export const memberName = (id: string): string => id.replace(/\[(\d+)\]/g, '$1').replace(/\./g, '_');

/** Enum value to a C++ / TS identifier: `1/16T` -> `d_1_16T`, `up-down` -> `up_down`. */
export function valueName(value: string): string {
  const s = value.replace(/[^A-Za-z0-9]+/g, '_');
  return /^[0-9]/.test(s) ? `d_${s}` : s;
}

export interface EnumList {
  readonly name: string;
  readonly values: readonly string[];
}

/** The named enumerations shared by the Patch, in a stable order. Sub-lists (delay/pattern division) reuse `Division`. */
export function enumLists(def: Definition): EnumList[] {
  const valuesOf = (id: string): readonly string[] => {
    const p = def.params.find((x) => x.id === id);
    if (!p || p.type !== 'enum') throw new Error(`${id} is not an enum parameter`);
    return p.values;
  };
  return [
    { name: 'VoiceMode', values: valuesOf('voice.mode') },
    { name: 'FilterSlope', values: valuesOf('filter.slope') },
    { name: 'Wavetable', values: def.enums.wavetables },
    { name: 'Division', values: def.enums.divisions },
    { name: 'LfoShape', values: def.enums.lfoShapes },
    { name: 'ModSource', values: def.enums.modSources },
    { name: 'ModDestination', values: def.enums.modDestinations },
    { name: 'PatternMode', values: def.enums.patternModes },
    { name: 'PatternOrder', values: def.enums.patternOrders },
  ];
}

/** The named enumeration an enum field draws its values from (a prefix of it for division sub-ranges). */
export function enumOf(def: Definition, field: FieldSpec): EnumList {
  if (field.type !== 'enum') throw new Error(`${field.id} is not an enum`);
  const match = enumLists(def).find(
    (l) => field.values.length <= l.values.length && field.values.every((v, i) => l.values[i] === v),
  );
  if (!match) throw new Error(`${field.id}: values match no known enumeration`);
  return match;
}
