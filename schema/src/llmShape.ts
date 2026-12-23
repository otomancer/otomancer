// The LLM-facing shape: a derived view of the Patch, with its inverse mapping ([Generation contract v1, LLM-facing
// shape](../../docs/generation-contract.md#llm-facing-shape)). Both directions are driven by the schema definition, so
// a schema change cannot leave them behind. The Patch JSON and `schemaVersion` are unchanged.
//
// Two shapes, one per provider capability:
// - `arrays`: the Patch JSON layout (`engine.mod[6]`, `macros[4]`), for providers that enforce array lengths (OpenAI);
// - `fixed`: `mod0..mod5` and `macro0..macro3` keys, for providers that cannot enforce `minItems` > 1 (Anthropic).
//   Only `targets`, `chord` and `steps` stay arrays.
//
// Differences from the Patch, in both shapes: no `schemaVersion`; no Macro `value`; `pattern` is nullable (`null` is
// `mode: off`, so the `mode` enum has no `off`); keys are in the order they must stream: engine, tempo, macros,
// pattern, name, explanation; every field carries its meaning, unit and range as `description`.
import { initPatch } from './patchJson.ts';
import type { PatchJson } from './patchJson.ts';
import { stepFieldKey } from './ids.ts';
import type { ArrayFieldSpec, Definition, FieldSpec, NumberSpec } from './types.ts';

export type LlmShape = 'arrays' | 'fixed';
export const LLM_SHAPES: readonly LlmShape[] = ['arrays', 'fixed'];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

const NAME_DESCRIPTION = 'Short Patch name (a few words), in the language of the Prompt.';
const EXPLANATION_DESCRIPTION = 'Two to four sentences saying what the sound is and how the Macros shape it, in the language of the Prompt.';
const PATTERN_DESCRIPTION =
  '`pattern` is null unless the Prompt implies motion, rhythm or a drone. Otherwise: arpeggiate the note set (`arp`), play the step sequence on it (`sequence`) or hold it as a drone (`drone`).';
const MODE_DESCRIPTION = 'Arpeggiate the note set, play the step sequence on it, or hold it as a drone.';

const num = (v: number): string => String(v);
const rangeText = (f: NumberSpec): string => `${f.unit}, ${num(f.min)} to ${num(f.max)}`;

function leafSchema(def: Definition, f: FieldSpec, description?: string): Json {
  if (f.type === 'enum') return { type: 'string', enum: [...f.values], description: description ?? f.meaning };
  if (f.type === 'bool') return { type: 'boolean', description: description ?? f.meaning };
  return {
    type: f.type === 'int' ? 'integer' : 'number',
    description: `${description ?? f.meaning} (${rangeText(f)})`,
    minimum: f.min,
    maximum: f.max,
  };
}

const objectOf = (properties: Json): Json => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

/** `mod[2].amount` -> `['mod', 2, 'amount']`; `fx.delay.time` -> `['fx', 'delay', 'time']`. */
function pathOf(id: string): (string | number)[] {
  return id.split('.').flatMap((part) => {
    const m = /^(\w+)\[(\d+)\]$/.exec(part);
    return m ? [m[1]!, Number(m[2])] : [part];
  });
}

function slotDescription(def: Definition, f: FieldSpec): string | undefined {
  if (!/^mod\[\d+\]\.destination$/.test(f.id)) return undefined;
  const scales = Object.entries(def.modDestinationFullScale).filter(([k]) => k !== 'none').map(([k, v]) => `${k} ${v}`);
  return `${f.meaning} Full scale at amount ±100 %: ${scales.join('; ')}.`;
}

function engineSchema(def: Definition, shape: LlmShape): Json {
  const root: Json = {};
  const slots: Json[] = [];
  for (const p of def.params) {
    const path = pathOf(p.id);
    const leaf = leafSchema(def, p, slotDescription(def, p));
    if (path[0] === 'mod') {
      const slot = path[1] as number;
      (slots[slot] ??= {})[path[2] as string] = leaf;
      continue;
    }
    let node = root;
    for (const seg of path.slice(0, -1) as string[]) node = (node[seg] ??= {}) as Json;
    node[path.at(-1) as string] = leaf;
  }
  // The mod slots sit where `mod` first appears in the parameter order (after lfo2, before fx).
  const out: Json = {};
  const build = (node: Json): Json => objectOf(Object.fromEntries(Object.entries(node).map(([k, v]) => [k, isSchemaLeaf(v) ? v : build(v as Json)])));
  const modAt = def.params.findIndex((p) => p.id.startsWith('mod['));
  let placed = false;
  const modSchema = (): Json[] => slots.map((s) => objectOf(s));
  const insertMod = () => {
    if (placed) return;
    placed = true;
    if (shape === 'arrays') out.mod = { type: 'array', items: modSchema()[0], minItems: def.modSlots, maxItems: def.modSlots, description: `${def.modSlots} modulation slots; a slot with source \`none\` or destination \`none\` does nothing.` };
    else modSchema().forEach((s, i) => (out[`mod${i}`] = s));
  };
  const groupsBefore = new Set(def.params.slice(0, modAt).map((p) => pathOf(p.id)[0] as string));
  for (const [k, v] of Object.entries(root)) {
    if (!groupsBefore.has(k)) insertMod();
    out[k] = isSchemaLeaf(v) ? v : build(v as Json);
  }
  insertMod();
  return objectOf(out);
}

const isSchemaLeaf = (v: unknown): boolean => isObject(v) && typeof v.type === 'string';

function macrosSchema(def: Definition, shape: LlmShape): Json {
  const floats = def.params.filter((p) => p.type === def.macros.target.paramType).map((p) => p.id);
  const { macros } = def;
  const macro = objectOf({
    name: {
      type: 'string',
      minLength: macros.nameLength.min,
      maxLength: macros.nameLength.max,
      description: `Evocative label named after the Prompt's imagery, ${macros.nameLength.min} to ${macros.nameLength.max} characters, in the language of the Prompt.`,
    },
    targets: {
      type: 'array',
      minItems: 0,
      maxItems: macros.maxTargets,
      description: `What the Macro moves: 0 to ${macros.maxTargets} relative offsets, each on a different \`float\` parameter. At Macro position 1 the parameter moves by \`amount\` % of its range.`,
      items: objectOf({
        param: { type: 'string', enum: floats, description: 'A `float` parameter id (never an int, enum or bool).' },
        amount: {
          type: 'number',
          minimum: macros.amount.min,
          maximum: macros.amount.max,
          description: `Offset at Macro position 1, as a share of the parameter's range (${macros.amount.unit}, ${macros.amount.min} to ${macros.amount.max}); negative moves it down.`,
        },
      }),
    },
  });
  if (shape === 'arrays') {
    return { type: 'array', items: macro, minItems: macros.count, maxItems: macros.count, description: `Exactly ${macros.count} Macros, named after the Prompt's imagery.` };
  }
  return objectOf(Object.fromEntries(Array.from({ length: macros.count }, (_, i) => [`macro${i}`, macro])));
}

function patternSchema(def: Definition): Json {
  const properties: Json = {};
  for (const f of def.pattern.fields) {
    const key = f.id.replace('pattern.', '');
    if (f.type === 'array') {
      const a = f as ArrayFieldSpec;
      if (key === 'chord') {
        const c = def.pattern.chord;
        properties.chord = {
          type: 'array',
          minItems: a.minLength,
          maxItems: a.maxLength,
          description: `${a.meaning} (${c.unit}, ${c.itemMin} to ${c.itemMax})`,
          items: { type: 'integer', minimum: c.itemMin, maximum: c.itemMax, description: `Interval above \`root\` (${c.unit}).` },
        };
      } else {
        properties.steps = {
          type: 'array',
          minItems: a.minLength,
          maxItems: a.maxLength,
          description: a.meaning,
          items: objectOf(Object.fromEntries(def.pattern.stepFields.map((s) => [stepFieldKey(s.id), leafSchema(def, s)]))),
        };
      }
    } else if (key === 'mode') {
      const values = (f as Extract<FieldSpec, { type: 'enum' }>).values.filter((v) => v !== 'off');
      properties.mode = { type: 'string', enum: values, description: MODE_DESCRIPTION };
    } else properties[key] = leafSchema(def, f as FieldSpec);
  }
  return objectOf(properties);
}

export interface LlmOptions {
  /** A Refinement answer: it starts with the booleans `changesMacros` and `changesPattern`. */
  readonly refinement?: boolean;
  /** An answer to a request that carries a Reference image: it starts with `imageReading`, before any other field. */
  readonly image?: boolean;
}

/** The field's description is part of `imageContractVersion`. */
export const IMAGE_READING_DESCRIPTION = 'One or two sentences on what the reference image shows and the mood, matter, light and movement you take from it. Write it before choosing any value. Describe no people.';

const CHANGES_MACROS_DESCRIPTION = 'true only if the request is about the Macros (their names or targets); otherwise keep every Macro name and target exactly as in the current Patch.';
const CHANGES_PATTERN_DESCRIPTION = 'true only if the request is about the Pattern (its presence, mode, notes or steps); otherwise keep `pattern` exactly as in the current Patch.';

/** The JSON Schema the adapter hands to the provider's structured-output field. */
export function llmJsonSchema(def: Definition, shape: LlmShape, options: LlmOptions = {}): Json {
  return objectOf({
    ...(options.image ? { imageReading: { type: 'string', description: IMAGE_READING_DESCRIPTION } } : {}),
    ...(options.refinement
      ? { changesMacros: { type: 'boolean', description: CHANGES_MACROS_DESCRIPTION }, changesPattern: { type: 'boolean', description: CHANGES_PATTERN_DESCRIPTION } }
      : {}),
    engine: engineSchema(def, shape),
    tempo: leafSchema(def, def.tempo),
    macros: macrosSchema(def, shape),
    pattern: { anyOf: [{ type: 'null' }, patternSchema(def)], description: PATTERN_DESCRIPTION },
    name: { type: 'string', description: NAME_DESCRIPTION },
    explanation: { type: 'string', description: EXPLANATION_DESCRIPTION },
  });
}

export interface LlmShapeError {
  readonly path: string;
  readonly reason: string;
}

export type LlmToPatch =
  | { readonly ok: true; readonly patch: PatchJson; readonly explanation: string; readonly imageReading?: string; readonly changesMacros?: boolean; readonly changesPattern?: boolean }
  | { readonly ok: false; readonly errors: readonly LlmShapeError[] };

/** Checks the exact key set of an object, reporting unknown and missing keys. */
function keysOf(value: unknown, path: string, keys: readonly string[], errors: LlmShapeError[]): Json | null {
  if (!isObject(value)) {
    errors.push({ path: path || '(root)', reason: 'must be an object' });
    return null;
  }
  const at = (k: string) => (path ? `${path}.${k}` : k);
  for (const k of Object.keys(value)) if (!keys.includes(k)) errors.push({ path: at(k), reason: 'unknown key' });
  for (const k of keys) if (!Object.hasOwn(value, k)) errors.push({ path: at(k), reason: 'missing key' });
  return value;
}

const slotKeys = (def: Definition) => Array.from({ length: def.modSlots }, (_, i) => `mod${i}`);
const macroKeys = (def: Definition) => Array.from({ length: def.macros.count }, (_, i) => `macro${i}`);

/**
 * Maps an LLM answer back to the Patch container shape. Structural problems that the mapping itself would hide (a
 * missing or unknown wrapper key, a Macro `value`, `mode: off`) are reported here; everything else is passed through
 * for `validation` to check.
 */
export function llmToPatch(def: Definition, llm: unknown, shape: LlmShape, options: LlmOptions = {}): LlmToPatch {
  const errors: LlmShapeError[] = [];
  const refinement = options.refinement === true;
  const root = keysOf(llm, '', [...(options.image ? ['imageReading'] : []), ...(refinement ? ['changesMacros', 'changesPattern'] : []), 'engine', 'tempo', 'macros', 'pattern', 'name', 'explanation'], errors);
  if (!root) return { ok: false, errors };

  let engine: unknown = root.engine;
  if (shape === 'fixed' && isObject(engine)) {
    engine = unwrapMod(def, engine, errors);
  }

  let macros: unknown = root.macros;
  if (shape === 'fixed') {
    const o = keysOf(macros, 'macros', macroKeys(def), errors);
    macros = o ? macroKeys(def).map((k) => o[k]) : null;
  }
  if (Array.isArray(macros)) {
    macros = macros.map((m, i) => {
      const o = keysOf(m, `macros[${i}]`, ['name', 'targets'], errors);
      return o ? { name: o.name, value: 0, targets: o.targets } : m;
    });
  }

  let pattern: unknown = root.pattern;
  if (pattern === null) pattern = initPatch(def).pattern;
  else if (isObject(pattern)) {
    if (pattern.mode === 'off') errors.push({ path: 'pattern.mode', reason: 'must be one of arp, sequence, drone (use null for off)' });
  }

  if (errors.length > 0) return { ok: false, errors };
  if (typeof root.explanation !== 'string') errors.push({ path: 'explanation', reason: 'must be a string' });
  if (options.image && typeof root.imageReading !== 'string') errors.push({ path: 'imageReading', reason: 'must be a string' });
  if (refinement) {
    for (const k of ['changesMacros', 'changesPattern']) if (typeof root[k] !== 'boolean') errors.push({ path: k, reason: 'must be a boolean' });
  }
  if (errors.length > 0) return { ok: false, errors };
  const explanation = root.explanation as string;
  const changes = refinement ? { changesMacros: root.changesMacros as boolean, changesPattern: root.changesPattern as boolean } : {};
  return { ok: true, ...(options.image ? { imageReading: root.imageReading as string } : {}), ...changes, patch: { schemaVersion: def.schemaVersion, name: root.name as string, tempo: root.tempo as number, engine, macros, pattern } as PatchJson, explanation };
}

/** `engine` with `mod0..mod5` folded into a `mod` array, in the position of the first slot. */
function unwrapMod(def: Definition, engine: Json, errors: LlmShapeError[]): Json {
  const keys = slotKeys(def);
  if (Object.hasOwn(engine, 'mod')) errors.push({ path: 'engine.mod', reason: 'unknown key' });
  for (const k of keys) if (!Object.hasOwn(engine, k)) errors.push({ path: `engine.${k}`, reason: 'missing key' });
  const out: Json = {};
  let placed = false;
  for (const [k, v] of Object.entries(engine)) {
    if (keys.includes(k)) {
      if (!placed) {
        placed = true;
        out.mod = keys.map((s) => engine[s]);
      }
    } else out[k] = v;
  }
  return out;
}

/** A Patch in the LLM-facing shape: for few-shot examples, tests, and the Refinement input. `pattern: off` becomes null. */
export function patchToLlm(def: Definition, patch: PatchJson, shape: LlmShape, explanation: string): Json {
  let engine: Json = patch.engine as Json;
  if (shape === 'fixed') {
    engine = {};
    for (const [k, v] of Object.entries(patch.engine as Json)) {
      if (k === 'mod') (v as unknown[]).forEach((slot, i) => (engine[`mod${i}`] = slot));
      else engine[k] = v;
    }
  }
  const macros = patch.macros.map((m: { name: string; targets: unknown }) => ({ name: m.name, targets: m.targets }));
  return {
    engine,
    tempo: patch.tempo,
    macros: shape === 'arrays' ? macros : Object.fromEntries(macros.map((m: unknown, i: number) => [`macro${i}`, m])),
    pattern: patch.pattern.mode === 'off' ? null : patch.pattern,
    name: patch.name,
    explanation,
  };
}
