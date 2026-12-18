export type Curve = 'lin' | 'log' | 'log0' | 'int';

interface FieldBase {
  /** Dotted id as written in the Patch schema document, e.g. `filter.cutoff`. */
  readonly id: string;
  readonly meaning: string;
}

export interface NumberSpec extends FieldBase {
  readonly type: 'float' | 'int';
  readonly min: number;
  readonly max: number;
  readonly unit: string;
  readonly curve: Curve;
  readonly default: number;
}

export interface EnumSpec extends FieldBase {
  readonly type: 'enum';
  readonly values: readonly string[];
  readonly default: string;
}

export interface BoolSpec extends FieldBase {
  readonly type: 'bool';
  readonly default: boolean;
}

export type FieldSpec = NumberSpec | EnumSpec | BoolSpec;

/** An Engine parameter: a field plus its stable numeric id (`num`). */
export type ParamSpec = FieldSpec & { readonly num: number };

export interface Definition {
  readonly schemaVersion: number;
  readonly enums: {
    readonly wavetables: readonly string[];
    readonly divisions: readonly string[];
    readonly lfoShapes: readonly string[];
    readonly modSources: readonly string[];
    readonly modDestinations: readonly string[];
    readonly patternModes: readonly string[];
    readonly patternOrders: readonly string[];
  };
  /** Number of modulation slots (`mod[0]` … `mod[n-1]`). */
  readonly modSlots: number;
  /** "Full scale at amount ±100 %" text per modulation destination. */
  readonly modDestinationFullScale: Readonly<Record<string, string>>;
  readonly params: readonly ParamSpec[];
  readonly tempo: NumberSpec;
  readonly macros: {
    readonly count: number;
    readonly maxTargets: number;
    readonly nameLength: { readonly min: number; readonly max: number };
    readonly value: { readonly min: number; readonly max: number };
    readonly amount: { readonly min: number; readonly max: number; readonly unit: string };
    /** Which parameters a Macro target may name, and whether a parameter may appear once per Macro only. */
    readonly target: { readonly paramType: 'float' | 'int'; readonly unique: boolean };
  };
  readonly pattern: {
    /** Top-level Pattern fields, in Patch key order. */
    readonly fields: readonly (FieldSpec | ArrayFieldSpec)[];
    readonly chord: {
      readonly maxLength: number;
      readonly itemMin: number;
      readonly itemMax: number;
      readonly unit: string;
      readonly default: readonly number[];
    };
    /** `defaultCount` default steps, built from the step fields' defaults. */
    readonly steps: { readonly maxLength: number; readonly defaultCount: number };
    readonly stepFields: readonly NumberSpec[];
  };
}

export interface ArrayFieldSpec extends FieldBase {
  readonly type: 'array';
  readonly minLength: number;
  readonly maxLength: number;
}
