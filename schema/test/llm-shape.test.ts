import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { definition, initPatch } from '../src/index.ts';
import { IMAGE_READING_DESCRIPTION, llmJsonSchema, llmToPatch, patchToLlm } from '../src/index.ts';
import type { LlmShape } from '../src/index.ts';

const SHAPES: LlmShape[] = ['arrays', 'fixed'];
type Node = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function walk(node: Node, visit: (n: Node, path: string) => void, path = '$'): void {
  visit(node, path);
  for (const [k, v] of Object.entries(node.properties ?? {})) walk(v as Node, visit, `${path}.${k}`);
  if (node.items) walk(node.items, visit, `${path}[]`);
  for (const [i, alt] of (node.anyOf ?? []).entries()) walk(alt, visit, `${path}|${i}`);
}

for (const shape of SHAPES) {
  test(`${shape}: top level is engine, tempo, macros, pattern, name, explanation, with no Macro value`, () => {
    const s = llmJsonSchema(definition, shape) as Node;
    assert.deepEqual(Object.keys(s.properties), ['engine', 'tempo', 'macros', 'pattern', 'name', 'explanation']);
    assert.deepEqual(s.required, Object.keys(s.properties));
    assert.equal(JSON.stringify(s).includes('"value"'), false);
    assert.equal(JSON.stringify(s).includes('schemaVersion'), false);
  });

  test(`${shape}: every object is strict, with required equal to its keys in order`, () => {
    walk(llmJsonSchema(definition, shape) as Node, (n, path) => {
      if (n.type !== 'object') return;
      assert.equal(n.additionalProperties, false, path);
      assert.deepEqual(n.required, Object.keys(n.properties), path);
    });
  });

  test(`${shape}: pattern is nullable, and its mode has no off`, () => {
    const p = (llmJsonSchema(definition, shape) as Node).properties.pattern;
    assert.equal(p.anyOf.length, 2);
    assert.deepEqual(p.anyOf[0], { type: 'null' });
    assert.deepEqual(p.anyOf[1].properties.mode.enum, ['arp', 'sequence', 'drone']);
    assert.match(p.description, /null unless the Prompt implies motion, rhythm or a drone/);
    assert.deepEqual(Object.keys(p.anyOf[1].properties), ['mode', 'root', 'chord', 'order', 'octaves', 'division', 'swing', 'steps']);
  });

  test(`${shape}: every numeric field names its unit and range in its description`, () => {
    let numbers = 0;
    walk(llmJsonSchema(definition, shape) as Node, (n, path) => {
      if (n.type !== 'number' && n.type !== 'integer') return;
      numbers++;
      assert.equal(typeof n.description, 'string', path);
      assert.ok(n.description.length > 0, path);
    });
    assert.ok(numbers > 60);
    const s = llmJsonSchema(definition, shape) as Node;
    assert.match(s.properties.engine.properties.filter.properties.cutoff.description, /\bHz\b/);
    assert.match(s.properties.tempo.description, /\bBPM\b/);
    assert.equal(s.properties.engine.properties.filter.properties.cutoff.minimum, 20);
  });

  test(`${shape}: the 83 engine parameters are all there`, () => {
    const count = (n: Node): number =>
      n.type === 'object' ? Object.values(n.properties as Record<string, Node>).reduce((a, c) => a + count(c), 0) : n.type === 'array' ? n.maxItems * count(n.items) : 1;
    assert.equal(count((llmJsonSchema(definition, shape) as Node).properties.engine), 83);
  });

  test(`${shape}: Init maps to the LLM shape and back, identically except for the dropped Macro values`, () => {
    const init = initPatch(definition);
    const llm = patchToLlm(definition, { ...init, name: 'Plain', macros: init.macros.map((m, i) => ({ ...m, name: `M${i}` })) }, shape, 'Because.');
    assert.deepEqual(Object.keys(llm), ['engine', 'tempo', 'macros', 'pattern', 'name', 'explanation']);
    assert.equal(llm.pattern, null);
    const back = llmToPatch(definition, llm, shape);
    assert.ok(back.ok);
    assert.deepEqual(back.patch, { ...init, name: 'Plain', macros: init.macros.map((m, i) => ({ ...m, name: `M${i}` })) });
    assert.equal(back.explanation, 'Because.');
  });

  test(`${shape}: the core's fixture Patches round-trip`, () => {
    const dir = new URL('../../core/tests/patches/', import.meta.url);
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
      const partial = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
      // Fixtures omit keys that take defaults; complete them on the engine tree first.
      const init = initPatch(definition);
      const patch = { ...init, ...partial, engine: deepMerge(init.engine, partial.engine ?? {}), pattern: { ...init.pattern, ...(partial.pattern ?? {}) }, macros: partial.macros ?? init.macros };
      const macros = patch.macros.map((m: Node) => ({ value: 0, ...m }));
      const full = { ...patch, macros: [...macros, ...init.macros.slice(macros.length)].map((m: Node) => ({ ...m, value: 0 })) };
      const back = llmToPatch(definition, patchToLlm(definition, full, shape, ''), shape);
      assert.ok(back.ok, file);
      if (full.pattern.mode === 'off') full.pattern = init.pattern; // `off` is lossy by design: it maps to the default Pattern
      assert.deepEqual(back.patch, full, file);
    }
  });
}

function deepMerge(a: Node, b: Node): Node {
  const out: Node = Array.isArray(a) ? [...a] : { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) && typeof a[k] === 'object' ? deepMerge(a[k], v) : v;
  return out;
}

test('a Pattern with mode off in the LLM shape is refused, and the mapping does not hide missing or unknown keys', () => {
  const llm = patchToLlm(definition, initPatch(definition), 'arrays', 'x');
  const withOff = { ...llm, pattern: { ...initPatch(definition).pattern } };
  const r = llmToPatch(definition, withOff, 'arrays');
  assert.equal(r.ok, false);
  assert.match(JSON.stringify(r), /pattern\.mode/);

  const { explanation: _e, ...missing } = llm;
  assert.equal(llmToPatch(definition, missing, 'arrays').ok, false);
  assert.equal(llmToPatch(definition, { ...llm, extra: 1 }, 'arrays').ok, false);

  const fixed = patchToLlm(definition, initPatch(definition), 'fixed', 'x') as Node;
  const noMacro = { ...fixed, macros: { macro0: fixed.macros.macro0 } };
  assert.equal(llmToPatch(definition, noMacro, 'fixed').ok, false);
  const extraMacro = { ...fixed, macros: { ...fixed.macros, macro4: fixed.macros.macro0 } };
  assert.equal(llmToPatch(definition, extraMacro, 'fixed').ok, false);
  const macroValue = { ...llm, macros: (llm.macros as Node[]).map((m) => ({ ...m, value: 0.5 })) };
  assert.equal(llmToPatch(definition, macroValue, 'arrays').ok, false);
});

test('fixed uses mod0..mod5 and macro0..macro3; only targets, chord and steps stay arrays', () => {
  const s = llmJsonSchema(definition, 'fixed') as Node;
  assert.deepEqual(Object.keys(s.properties.engine.properties.mod0.properties), ['source', 'destination', 'amount']);
  assert.equal(s.properties.engine.properties.mod, undefined);
  assert.deepEqual(Object.keys(s.properties.macros.properties), ['macro0', 'macro1', 'macro2', 'macro3']);
  const arrays: string[] = [];
  walk(s, (n, path) => n.type === 'array' && arrays.push(path));
  assert.deepEqual(arrays.map((p) => p.split('.').at(-1)).sort(), ['chord', 'steps', 'targets', 'targets', 'targets', 'targets'].sort());
  const a = llmJsonSchema(definition, 'arrays') as Node;
  assert.equal(a.properties.macros.minItems, 4);
  assert.equal(a.properties.macros.maxItems, 4);
  assert.equal(a.properties.engine.properties.mod.minItems, 6);
});

test('a non-string explanation is refused, not turned into an empty one', () => {
  const llm = patchToLlm(definition, initPatch(definition), 'arrays', 'x');
  assert.equal(llmToPatch(definition, { ...llm, explanation: 5 }, 'arrays').ok, false);
});

for (const shape of SHAPES) {
  test(`${shape}: a Refinement schema starts with changesMacros and changesPattern; the plain one has neither`, () => {
    const s = llmJsonSchema(definition, shape, { refinement: true }) as Node;
    assert.deepEqual(Object.keys(s.properties), ['changesMacros', 'changesPattern', 'engine', 'tempo', 'macros', 'pattern', 'name', 'explanation']);
    assert.deepEqual(s.required, Object.keys(s.properties));
    assert.equal(s.properties.changesMacros.type, 'boolean');
    assert.equal(s.properties.changesPattern.type, 'boolean');
    assert.equal(Object.hasOwn((llmJsonSchema(definition, shape) as Node).properties, 'changesMacros'), false);
  });

  test(`${shape}: a Refinement answer maps back with its declarations, and needs both booleans`, () => {
    const llm = patchToLlm(definition, initPatch(definition), shape, 'x');
    const answer = { changesMacros: false, changesPattern: true, ...llm };
    const back = llmToPatch(definition, answer, shape, { refinement: true });
    assert.ok(back.ok);
    assert.equal(back.changesMacros, false);
    assert.equal(back.changesPattern, true);
    assert.equal(llmToPatch(definition, llm, shape, { refinement: true }).ok, false, 'booleans missing');
    assert.equal(llmToPatch(definition, { ...answer, changesPattern: 'yes' }, shape, { refinement: true }).ok, false);
    assert.equal(llmToPatch(definition, answer, shape).ok, false, 'a plain answer must not carry them');
  });
}

for (const shape of SHAPES) {
  test(`${shape}: an image request's schema starts with imageReading, and the default schema is unchanged`, () => {
    const plain = llmJsonSchema(definition, shape) as Node;
    const s = llmJsonSchema(definition, shape, { image: true }) as Node;
    assert.deepEqual(Object.keys(s.properties), ['imageReading', ...Object.keys(plain.properties)]);
    assert.deepEqual(s.required, Object.keys(s.properties));
    assert.equal(s.properties.imageReading.type, 'string');
    assert.equal(s.properties.imageReading.description, IMAGE_READING_DESCRIPTION);
    assert.equal(Object.hasOwn(plain.properties, 'imageReading'), false);
  });

  test(`${shape}: with a Refinement and an image the booleans still come first of the Refinement's`, () => {
    const s = llmJsonSchema(definition, shape, { image: true, refinement: true }) as Node;
    assert.deepEqual(Object.keys(s.properties).slice(0, 3), ['imageReading', 'changesMacros', 'changesPattern']);
  });

  test(`${shape}: llmToPatch returns the imageReading of an image answer, and demands it`, () => {
    const patch = initPatch(definition);
    const answer = patchToLlm(definition, patch, shape, 'x');
    const withReading = { imageReading: 'A foggy harbour at dawn.', ...answer };
    const ok = llmToPatch(definition, withReading, shape, { image: true });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.imageReading, 'A foggy harbour at dawn.');
    const missing = llmToPatch(definition, answer, shape, { image: true });
    assert.equal(missing.ok, false);
    const unexpected = llmToPatch(definition, withReading, shape);
    assert.equal(unexpected.ok, false);
    const plain = llmToPatch(definition, answer, shape);
    assert.equal(plain.ok && plain.imageReading === undefined, true);
    const notString = llmToPatch(definition, { ...withReading, imageReading: 3 }, shape, { image: true });
    assert.equal(notString.ok, false);
  });
}
