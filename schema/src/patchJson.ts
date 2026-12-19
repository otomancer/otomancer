import { encodePatchBlob } from './blob.ts';
import type { BlobValue } from './blob.ts';
import { stepFieldKey } from './ids.ts';
import type { Definition, FieldSpec } from './types.ts';
import { computeLayout } from './layout.ts';

/**
 * A Patch as JSON, in the container shape of docs/patch-schema.md. Typed loosely on purpose: this module is the
 * engine's transport (tools, tests), not validation. Validation, clamping reports and rejection rules belong to the
 * `validation` module; the core clamps whatever it receives.
 */
export interface PatchJson {
  schemaVersion: number;
  name: string;
  tempo: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  engine: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  macros: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pattern: any;
}

const defaultValue = (f: FieldSpec): BlobValue => f.default as BlobValue;

/** Writes `value` at the nested location of a dotted id (`fx.delay.time`, `mod[2].amount`). */
function place(root: Record<string, unknown>, id: string, value: unknown): void {
  const keys = id.split('.').flatMap((part) => {
    const m = /^(\w+)\[(\d+)\]$/.exec(part);
    return m ? [m[1]!, Number(m[2])] : [part];
  });
  let node: any = root; // eslint-disable-line @typescript-eslint/no-explicit-any
  keys.forEach((key, i) => {
    if (i === keys.length - 1) node[key] = value;
    else node = node[key] ??= typeof keys[i + 1] === 'number' ? [] : {};
  });
}

/** The Init Patch: every parameter at its default, no Macro targets, the default one-step Pattern. */
export function initPatch(def: Definition): PatchJson {
  const engine: Record<string, unknown> = {};
  for (const p of def.params) place(engine, p.id, defaultValue(p));
  const pattern: Record<string, unknown> = {};
  for (const f of def.pattern.fields) {
    const key = f.id.replace('pattern.', '');
    if (key === 'chord') pattern[key] = [...def.pattern.chord.default];
    else if (key === 'steps') {
      pattern[key] = Array.from({ length: def.pattern.steps.defaultCount }, () =>
        Object.fromEntries(def.pattern.stepFields.map((s) => [stepFieldKey(s.id), s.default])),
      );
    } else pattern[key] = defaultValue(f as FieldSpec);
  }
  return {
    schemaVersion: def.schemaVersion,
    name: 'Init',
    tempo: def.tempo.default,
    engine,
    macros: Array.from({ length: def.macros.count }, () => ({ name: '', value: 0, targets: [] })),
    pattern,
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Flattens a Patch (full or partial: omitted keys take the defaults) into the engine's binary blob.
 * Unknown keys and unknown enum names throw, naming the offending path. Numbers are not range-checked here.
 */
export function encodePatchJson(def: Definition, patch: unknown): ArrayBuffer {
  const overrides: Record<string, BlobValue> = {};
  const fail = (path: string, why: string): never => {
    throw new Error(`Patch field ${path}: ${why}`);
  };
  if (!isObject(patch)) return fail('(root)', 'a Patch must be a JSON object');
  const known = new Set(['schemaVersion', 'name', 'tempo', 'engine', 'macros', 'pattern']);
  for (const key of Object.keys(patch)) if (!known.has(key)) fail(key, 'unknown key');
  if (patch.schemaVersion !== undefined) overrides.schemaVersion = patch.schemaVersion as number;
  if (patch.tempo !== undefined) overrides.tempo = patch.tempo as number;

  const ids = new Set(def.params.map((p) => p.id));
  const seen = new Set<string>();
  const walk = (node: unknown, prefix: string): void => {
    if (Array.isArray(node)) node.forEach((item, i) => walk(item, `${prefix}[${i}]`));
    else if (isObject(node)) for (const [k, v] of Object.entries(node)) walk(v, prefix ? `${prefix}.${k}` : k);
    else {
      if (!ids.has(prefix)) fail(prefix, 'unknown parameter');
      seen.add(prefix);
      overrides[prefix] = node as BlobValue;
    }
  };
  if (patch.engine !== undefined) walk(patch.engine, '');

  const macros = (patch.macros ?? []) as unknown[];
  if (macros.length > def.macros.count) fail('macros', 'too many Macros');
  macros.forEach((m, mi) => {
    if (!isObject(m)) return fail(`macros[${mi}]`, 'must be an object');
    if (m.value !== undefined) overrides[`macros[${mi}].value`] = m.value as number;
    const targets = (m.targets ?? []) as unknown[];
    if (targets.length > def.macros.maxTargets) fail(`macros[${mi}].targets`, 'too many targets');
    overrides[`macros[${mi}].targetCount`] = targets.length;
    targets.forEach((t, ti) => {
      const target = t as { param: string; amount: number };
      const param = def.params.find((p) => p.id === target.param);
      if (!param) fail(`macros[${mi}].targets[${ti}].param`, `unknown parameter ${String(target.param)}`);
      overrides[`macros[${mi}].targets[${ti}].param`] = param!.num;
      overrides[`macros[${mi}].targets[${ti}].amount`] = target.amount;
    });
  });

  const pattern = patch.pattern;
  if (pattern !== undefined) {
    if (!isObject(pattern)) return fail('pattern', 'must be an object');
    for (const [key, value] of Object.entries(pattern)) {
      if (key === 'chord') {
        const chord = value as number[];
        if (chord.length > def.pattern.chord.maxLength) fail('pattern.chord', 'too many notes');
        overrides['pattern.chordLength'] = chord.length;
        chord.forEach((n, i) => (overrides[`pattern.chord[${i}]`] = n));
      } else if (key === 'steps') {
        const steps = value as Record<string, number>[];
        if (steps.length > def.pattern.steps.maxLength) fail('pattern.steps', 'too many steps');
        overrides['pattern.stepCount'] = steps.length;
        const names = new Set(def.pattern.stepFields.map((f) => stepFieldKey(f.id)));
        steps.forEach((s, i) => {
          for (const [name, v] of Object.entries(s)) {
            if (!names.has(name)) fail(`pattern.steps[${i}].${name}`, 'unknown key');
            overrides[`pattern.steps[${i}].${name}`] = v;
          }
        });
      } else {
        if (!def.pattern.fields.some((f) => f.id === `pattern.${key}`)) fail(`pattern.${key}`, 'unknown key');
        overrides[`pattern.${key}`] = value as BlobValue;
      }
    }
  }
  try {
    return encodePatchBlob(def, overrides);
  } catch (e) {
    const message = (e as Error).message;
    // blob.ts names the field first ("oscA.table: nope is not one of ..."); keep that path in front.
    throw new Error(`Patch field ${message}`);
  }
}

export interface BlobTexts {
  readonly name: string;
  /** One name per Macro; the binary Patch carries no text. */
  readonly macroNames: readonly string[];
}

/** A float32 read back as the shortest decimal that is the same float32 (0.1, not 0.10000000149). */
const cleanFloat = (v: number): number => Number(v.toPrecision(7));

/**
 * The inverse of `encodePatchJson`: reads a binary Patch (for example the core's Capture) back into the Patch container
 * shape, with the names the caller supplies. Values are as the core holds them; the app validates the result afterwards.
 */
export function decodePatchBlob(def: Definition, blob: ArrayBuffer, texts: BlobTexts): PatchJson {
  const layout = computeLayout(def);
  if (blob.byteLength !== layout.size) throw new Error(`a binary Patch is ${layout.size} bytes, got ${blob.byteLength}`);
  const view = new DataView(blob);
  const at = new Map(layout.fields.map((f) => [f.path, f]));
  const raw = (path: string): number => {
    const f = at.get(path);
    if (!f) throw new Error(`no such Patch field: ${path}`);
    return f.scalar === 'int32' ? view.getInt32(f.offset, true) : cleanFloat(view.getFloat32(f.offset, true));
  };
  const valueOf = (spec: FieldSpec, path: string): BlobValue => {
    const v = raw(path);
    if (spec.type === 'enum') return spec.values[v] ?? spec.default;
    if (spec.type === 'bool') return v !== 0;
    return v;
  };

  const engine: Record<string, unknown> = {};
  for (const p of def.params) place(engine, p.id, valueOf(p, p.id));

  const pattern: Record<string, unknown> = {};
  for (const f of def.pattern.fields) {
    const key = f.id.replace('pattern.', '');
    if (key === 'chord') {
      pattern[key] = Array.from({ length: raw('pattern.chordLength') }, (_, i) => raw(`pattern.chord[${i}]`));
    } else if (key === 'steps') {
      pattern[key] = Array.from({ length: raw('pattern.stepCount') }, (_, i) =>
        Object.fromEntries(def.pattern.stepFields.map((s) => [stepFieldKey(s.id), raw(`pattern.steps[${i}].${stepFieldKey(s.id)}`)])),
      );
    } else pattern[key] = valueOf(f as FieldSpec, f.id);
  }

  const byNum = new Map(def.params.map((p) => [p.num, p.id]));
  const macros = Array.from({ length: def.macros.count }, (_, m) => ({
    name: texts.macroNames[m] ?? '',
    value: raw(`macros[${m}].value`),
    targets: Array.from({ length: raw(`macros[${m}].targetCount`) }, (_, t) => ({
      param: byNum.get(raw(`macros[${m}].targets[${t}].param`)) ?? '',
      amount: raw(`macros[${m}].targets[${t}].amount`),
    })).filter((t) => t.param !== ''),
  }));

  return { schemaVersion: raw('schemaVersion'), name: texts.name, tempo: raw('tempo'), engine, macros, pattern };
}
