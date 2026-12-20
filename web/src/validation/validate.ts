// The one validate-and-clamp path every incoming Patch takes (LLM, JSON import, share URL, factory, Capture).
// It is driven entirely by the schema definition: the field set, ranges, enums and array limits are read from
// `definition`, never listed here, so a schema change cannot leave validation behind.
import { encodePatchJson } from '@otomancer/schema';
import type { Definition, FieldSpec, NumberSpec, PatchJson } from '@otomancer/schema';

/**
 * - `llm`: repairs. Over-long arrays are truncated, duplicates dropped, and the report lists every correction.
 * - `import`: also used for share URLs and the factory asset. Clamps and reports out-of-range values;
 *   an over-long array, a duplicate or an over-long Macro name is a rejection, never repaired.
 * Structural errors (invalid JSON, missing or unknown key, invalid enum, wrong type) are errors on both paths.
 */
export type Rules = 'llm' | 'import';

export interface Correction {
  readonly kind: 'clamped' | 'truncated' | 'deduplicated' | 'restored' | 'levelled';
  /** Where it happened, in the Patch's own paths: `engine.filter.cutoff`, `macros[0].targets[2]`. */
  readonly path: string;
  readonly from: unknown;
  readonly to: unknown;
  /** `levelled`: `from` and `to` are the loudness in LUFS before and after, and this is `voice.level` in dB. */
  readonly level?: { readonly from: number; readonly to: number };
}

export interface Rejection {
  readonly path: string;
  readonly reason: string;
}

export type ValidationResult =
  | { readonly ok: true; readonly patch: PatchJson; readonly report: readonly Correction[] }
  | { readonly ok: false; readonly errors: readonly Rejection[] };

type Node =
  | { readonly kind: 'object'; readonly children: Map<string, Node> }
  | { readonly kind: 'array'; readonly items: Node[] }
  | { readonly kind: 'leaf'; readonly spec: FieldSpec };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The nested shape of `engine`, rebuilt from the dotted parameter ids (`fx.delay.time`, `mod[2].amount`). */
function engineShape(def: Definition): Node {
  const root: Node = { kind: 'object', children: new Map() };
  for (const spec of def.params) {
    const keys = spec.id.split('.').flatMap((part) => {
      const m = /^(\w+)\[(\d+)\]$/.exec(part);
      return m ? [m[1]!, Number(m[2])] : [part];
    });
    let node: Node = root;
    keys.forEach((key, i) => {
      const last = i === keys.length - 1;
      const child: Node = last
        ? { kind: 'leaf', spec }
        : typeof keys[i + 1] === 'number'
          ? { kind: 'array', items: [] }
          : { kind: 'object', children: new Map() };
      if (typeof key === 'number') {
        if (node.kind !== 'array') throw new Error(`schema definition: ${spec.id} indexes a non-array`);
        node.items[key] ??= child;
        node = node.items[key]!;
      } else {
        if (node.kind !== 'object') throw new Error(`schema definition: ${spec.id} names a key of an array`);
        if (!node.children.has(key)) node.children.set(key, child);
        node = node.children.get(key)!;
      }
    });
  }
  return root;
}

const shapes = new WeakMap<Definition, Node>();

const codePoints = (s: string): string[] => Array.from(s);

class Run {
  readonly report: Correction[] = [];
  readonly errors: Rejection[] = [];
  readonly def: Definition;
  readonly rules: Rules;
  constructor(def: Definition, rules: Rules) {
    this.def = def;
    this.rules = rules;
  }

  error(path: string, reason: string): void {
    this.errors.push({ path, reason });
  }

  /** A problem the LLM path repairs and the import path rejects. Returns true when the caller should repair. */
  repairable(path: string, reason: string): boolean {
    if (this.rules === 'llm') return true;
    this.error(path, reason);
    return false;
  }

  clamped(path: string, from: unknown, to: unknown): void {
    this.report.push({ kind: 'clamped', path, from, to });
  }

  object(node: unknown, path: string, keys: readonly string[]): Record<string, unknown> | null {
    if (!isObject(node)) {
      this.error(path || '(root)', 'must be an object');
      return null;
    }
    const at = (key: string) => (path ? `${path}.${key}` : key);
    for (const key of Object.keys(node)) if (!keys.includes(key)) this.error(at(key), 'unknown key');
    let complete = true;
    for (const key of keys) {
      if (!Object.hasOwn(node, key)) {
        this.error(at(key), 'missing key');
        complete = false;
      }
    }
    return complete ? node : null;
  }

  number(value: unknown, path: string, spec: { min: number; max: number; type?: string }): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      this.error(path, 'must be a finite number');
      return null;
    }
    let v = value;
    if (spec.type === 'int') v = Math.round(v);
    v = Math.min(spec.max, Math.max(spec.min, v));
    if (v !== value) this.clamped(path, value, v);
    return v;
  }

  field(value: unknown, path: string, spec: FieldSpec): number | string | boolean | null {
    if (spec.type === 'enum') {
      if (typeof value === 'string' && spec.values.includes(value)) return value;
      this.error(path, `must be one of ${spec.values.join(', ')}`);
      return null;
    }
    if (spec.type === 'bool') {
      if (typeof value === 'boolean') return value;
      this.error(path, 'must be true or false');
      return null;
    }
    return this.number(value, path, spec as NumberSpec);
  }

  /** The array's items; null (with an error) if it is not an array or has fewer than `min` items. */
  array(value: unknown, path: string, min: number): unknown[] | null {
    if (!Array.isArray(value)) {
      this.error(path, 'must be an array');
      return null;
    }
    if (value.length < min) {
      this.error(path, `needs at least ${min} item${min === 1 ? '' : 's'}`);
      return null;
    }
    return value;
  }

  truncate<T>(items: T[], path: string, max: number): T[] {
    if (items.length <= max) return items;
    if (!this.repairable(path, `at most ${max} items, got ${items.length}`)) return items;
    this.report.push({ kind: 'truncated', path, from: items.length, to: max });
    return items.slice(0, max);
  }

  /** Drops every later duplicate of `key(item)`; the path of each is `at(index)`. */
  unique<T>(items: T[], key: (item: T) => unknown, at: (index: number) => string): T[] {
    const seen = new Set<unknown>();
    const kept: T[] = [];
    items.forEach((item, i) => {
      const k = key(item);
      if (!seen.has(k)) {
        seen.add(k);
        kept.push(item);
      } else if (this.repairable(at(i), 'duplicate')) {
        this.report.push({ kind: 'deduplicated', path: at(i), from: item, to: null });
      }
    });
    return kept;
  }

  tree(value: unknown, path: string, node: Node): unknown {
    if (node.kind === 'leaf') return this.field(value, path, node.spec);
    if (node.kind === 'object') {
      const o = this.object(value, path, [...node.children.keys()]);
      if (!o) return null;
      return Object.fromEntries([...node.children].map(([key, child]) => [key, this.tree(o[key], `${path}.${key}`, child)]));
    }
    const items = this.array(value, path, node.items.length);
    if (!items) return null;
    const kept = this.truncate(items, path, node.items.length);
    return node.items.map((child, i) => this.tree(kept[i], `${path}[${i}]`, child));
  }
}

function macros(run: Run, value: unknown, path: string): unknown {
  const { def } = run;
  const items = run.array(value, path, def.macros.count);
  if (!items) return null;
  const floatParams = new Set(def.params.filter((p) => p.type === def.macros.target.paramType).map((p) => p.id));
  return run.truncate(items, path, def.macros.count).map((macro, mi) => {
    const mp = `${path}[${mi}]`;
    const o = run.object(macro, mp, ['name', 'value', 'targets']);
    if (!o) return null;

    let name = o.name;
    if (typeof name !== 'string') run.error(`${mp}.name`, 'must be a string');
    else if (codePoints(name).length > def.macros.nameLength.max) {
      const cut = codePoints(name).slice(0, def.macros.nameLength.max).join('');
      if (run.repairable(`${mp}.name`, `at most ${def.macros.nameLength.max} characters`)) {
        run.report.push({ kind: 'truncated', path: `${mp}.name`, from: name, to: cut });
        name = cut;
      }
    }
    const v = run.number(o.value, `${mp}.value`, def.macros.value);

    let targets: unknown = null;
    const raw = run.array(o.targets, `${mp}.targets`, 0);
    if (raw) {
      // Truncate first: an item that is cut is never validated, so it cannot fail the Patch or inflate the report.
      const checked = run.truncate(raw, `${mp}.targets`, def.macros.maxTargets).map((t, ti) => {
        const tp = `${mp}.targets[${ti}]`;
        const to = run.object(t, tp, ['param', 'amount']);
        if (!to) return null;
        const amount = run.number(to.amount, `${tp}.amount`, def.macros.amount);
        if (typeof to.param !== 'string' || !floatParams.has(to.param)) {
          run.error(`${tp}.param`, `must be the id of a ${def.macros.target.paramType} parameter`);
          return null;
        }
        return { param: to.param, amount };
      });
      targets = def.macros.target.unique
        ? run.unique(checked, (t) => t?.param ?? Symbol(), (i) => `${mp}.targets[${i}]`)
        : checked;
    }
    return { name, value: v, targets };
  });
}

function pattern(run: Run, value: unknown, path: string): unknown {
  const { def } = run;
  const keys = def.pattern.fields.map((f) => f.id.replace('pattern.', ''));
  const o = run.object(value, path, keys);
  if (!o) return null;
  const out: Record<string, unknown> = {};
  for (const f of def.pattern.fields) {
    const key = f.id.replace('pattern.', '');
    const p = `${path}.${key}`;
    if (key === 'chord') {
      const raw = run.array(o[key], p, 1);
      if (!raw) {
        out[key] = null;
        continue;
      }
      const c = def.pattern.chord;
      const items = run.truncate(raw, p, c.maxLength).map((n, i) => run.number(n, `${p}[${i}]`, { min: c.itemMin, max: c.itemMax, type: 'int' }));
      out[key] = run.unique(items, (n) => n ?? Symbol(), (i) => `${p}[${i}]`);
    } else if (key === 'steps') {
      const raw = run.array(o[key], p, 1);
      if (!raw) {
        out[key] = null;
        continue;
      }
      const names = def.pattern.stepFields.map((s) => s.id.replace('steps[k].', ''));
      const steps = run.truncate(raw, p, def.pattern.steps.maxLength).map((step, i) => {
        const sp = `${p}[${i}]`;
        const so = run.object(step, sp, names);
        if (!so) return null;
        return Object.fromEntries(def.pattern.stepFields.map((s, j) => [names[j]!, run.number(so[names[j]!], `${sp}.${names[j]}`, s)]));
      });
      out[key] = steps;
    } else out[key] = run.field(o[key], p, f as FieldSpec);
  }
  return out;
}

/**
 * Validates `input` (a Patch value or its JSON text) against the schema definition and returns the corrected
 * Patch with a report of every correction, or every reason it was rejected. The input is never mutated.
 */
export function validatePatch(def: Definition, input: unknown, rules: Rules): ValidationResult {
  let value = input;
  if (typeof input === 'string') {
    try {
      value = JSON.parse(input);
    } catch (e) {
      return { ok: false, errors: [{ path: '(root)', reason: `invalid JSON: ${(e as Error).message}` }] };
    }
  }
  const run = new Run(def, rules);
  const root = run.object(value, '', ['schemaVersion', 'name', 'tempo', 'engine', 'macros', 'pattern']);
  let patch: unknown = null;
  if (root) {
    if (root.schemaVersion !== def.schemaVersion) {
      const newer = typeof root.schemaVersion === 'number' && root.schemaVersion > def.schemaVersion;
      run.error('schemaVersion', newer ? 'created with a newer version' : `must be ${def.schemaVersion}`);
    }
    if (typeof root.name !== 'string') run.error('name', 'must be a string');
    const tempo = run.number(root.tempo, 'tempo', def.tempo);
    let shape = shapes.get(def);
    if (!shape) shapes.set(def, (shape = engineShape(def)));
    const engine = run.tree(root.engine, 'engine', shape);
    patch = {
      schemaVersion: def.schemaVersion,
      name: root.name,
      tempo,
      engine,
      macros: macros(run, root.macros, 'macros'),
      pattern: pattern(run, root.pattern, 'pattern'),
    };
  }
  if (run.errors.length > 0) return { ok: false, errors: run.errors };
  return { ok: true, patch: patch as PatchJson, report: run.report };
}

/** A validated Patch as the engine's flat binary struct: enums become indices, arrays are padded to capacity. */
export function patchToBlob(def: Definition, patch: PatchJson): ArrayBuffer {
  return encodePatchJson(def, patch);
}
