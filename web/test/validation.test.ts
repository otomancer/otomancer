import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { validatePatch } from '../src/validation/validate.ts';

// Hand-written fixtures: a Patch is a plain JSON value, edited here through small helpers.
const fresh = (): any => structuredClone(initPatch(definition));
const llm = (patch: unknown) => validatePatch(definition, patch, 'llm');
const imported = (patch: unknown) => validatePatch(definition, patch, 'import');

function okPatch(result: ReturnType<typeof validatePatch>): PatchJson {
  assert.ok(result.ok, result.ok ? '' : JSON.stringify(result.errors));
  return result.patch;
}
function errors(result: ReturnType<typeof validatePatch>): readonly { path: string; reason: string }[] {
  assert.ok(!result.ok, 'expected a rejection');
  return result.errors;
}

test('Init passes both rule sets unchanged, with an empty report', () => {
  for (const rules of ['llm', 'import'] as const) {
    const result = validatePatch(definition, fresh(), rules);
    assert.ok(result.ok);
    assert.deepEqual(result.report, []);
    assert.deepEqual(result.patch, initPatch(definition));
  }
});

test('JSON text is accepted; invalid JSON is an error on both paths', () => {
  assert.ok(llm(JSON.stringify(fresh())).ok);
  for (const run of [llm, imported]) {
    const e = errors(run('{"schemaVersion": 1,'));
    assert.equal(e[0]!.path, '(root)');
    assert.match(e[0]!.reason, /JSON/);
  }
});

test('out of range values are clamped and reported on both paths', () => {
  for (const run of [llm, imported]) {
    const p = fresh();
    p.engine.filter.cutoff = 99999;
    p.tempo = 1;
    const result = run(p);
    assert.ok(result.ok);
    assert.equal(result.patch.engine.filter.cutoff, 20000);
    assert.equal(result.patch.tempo, 40);
    assert.deepEqual(
      result.report.map((c) => [c.kind, c.path, c.from, c.to]),
      [
        ['clamped', 'tempo', 1, 40],
        ['clamped', 'engine.filter.cutoff', 99999, 20000],
      ],
    );
  }
});

test('an int parameter given a fraction is rounded and reported', () => {
  const p = fresh();
  p.engine.voice.bendRange = 2.6;
  const result = llm(p);
  assert.ok(result.ok);
  assert.equal(result.patch.engine.voice.bendRange, 3);
  assert.equal(result.report[0]!.kind, 'clamped');
});

test('structural errors are errors on both paths: missing key, unknown key, invalid enum, wrong type', () => {
  for (const run of [llm, imported]) {
    const missing = fresh();
    delete missing.engine.filter.cutoff;
    assert.deepEqual(errors(run(missing)).map((x) => x.path), ['engine.filter.cutoff']);

    const unknown = fresh();
    unknown.engine.filter.wobble = 1;
    assert.deepEqual(errors(run(unknown)).map((x) => x.path), ['engine.filter.wobble']);

    const topLevel = fresh();
    topLevel.author = 'me';
    assert.deepEqual(errors(run(topLevel)).map((x) => x.path), ['author']);

    const badEnum = fresh();
    badEnum.engine.oscA.table = 'nope';
    assert.deepEqual(errors(run(badEnum)).map((x) => x.path), ['engine.oscA.table']);

    const wrongType = fresh();
    wrongType.engine.filter.cutoff = '800';
    assert.deepEqual(errors(run(wrongType)).map((x) => x.path), ['engine.filter.cutoff']);

    const notAnObject = fresh();
    notAnObject.pattern = null;
    assert.deepEqual(errors(run(notAnObject)).map((x) => x.path), ['pattern']);
  }
});

test('a Patch from a newer or different schemaVersion is an error', () => {
  const p = fresh();
  p.schemaVersion = 2;
  const e = errors(imported(p));
  assert.equal(e[0]!.path, 'schemaVersion');
  assert.match(e[0]!.reason, /newer/);
});

test('every error is listed, not just the first', () => {
  const p = fresh();
  p.engine.filter.wobble = 1;
  p.engine.oscA.table = 'nope';
  assert.equal(errors(imported(p)).length, 2);
});

test('LLM path: an over-long array is truncated and reported; import path rejects it', () => {
  const p = fresh();
  p.pattern.steps = Array.from({ length: 18 }, () => structuredClone(p.pattern.steps[0]));
  p.pattern.chord = [0, 3, 5, 7, 10, 12, 14, 17];
  p.macros[0].targets = Array.from({ length: 9 }, (_, i) => ({ param: definition.params.filter((d) => d.type === 'float')[i]!.id, amount: 10 }));
  p.macros[1].name = 'x'.repeat(30);

  const fixed = okPatch(llm(p));
  assert.equal(fixed.pattern.steps.length, 16);
  assert.deepEqual(fixed.pattern.chord, [0, 3, 5, 7, 10, 12]);
  assert.equal(fixed.macros[0]!.targets.length, 8);
  assert.equal(fixed.macros[1]!.name.length, 24);
  const result = llm(p);
  assert.ok(result.ok);
  assert.deepEqual(
    result.report.filter((c) => c.kind === 'truncated').map((c) => c.path),
    ['macros[0].targets', 'macros[1].name', 'pattern.chord', 'pattern.steps'],
  );

  assert.deepEqual(
    errors(imported(p)).map((x) => x.path),
    ['macros[0].targets', 'macros[1].name', 'pattern.chord', 'pattern.steps'],
  );
});

test('an empty chord or step list is an error: a Patch holds at least one of each', () => {
  for (const key of ['chord', 'steps']) {
    const p = fresh();
    p.pattern[key] = [];
    assert.deepEqual(errors(llm(p)).map((x) => x.path), [`pattern.${key}`]);
  }
});

test('LLM path: a duplicate chord interval or Macro target drops the later one; import path rejects', () => {
  const p = fresh();
  p.pattern.chord = [0, 7, 7, 12, 0];
  p.macros[2].targets = [
    { param: 'filter.cutoff', amount: 10 },
    { param: 'fx.reverb.mix', amount: 20 },
    { param: 'filter.cutoff', amount: -50 },
  ];

  const result = llm(p);
  assert.ok(result.ok);
  assert.deepEqual(result.patch.pattern.chord, [0, 7, 12]);
  assert.deepEqual(result.patch.macros[2]!.targets, [
    { param: 'filter.cutoff', amount: 10 },
    { param: 'fx.reverb.mix', amount: 20 },
  ]);
  assert.deepEqual(
    result.report.map((c) => [c.kind, c.path]),
    [
      ['deduplicated', 'macros[2].targets[2]'],
      ['deduplicated', 'pattern.chord[2]'],
      ['deduplicated', 'pattern.chord[4]'],
    ],
  );
  assert.deepEqual(errors(imported(p)).map((x) => x.path), ['macros[2].targets[2]', 'pattern.chord[2]', 'pattern.chord[4]']);
});

test('chord items that collide only after clamping are duplicates too', () => {
  const p = fresh();
  p.pattern.chord = [24, 30];
  const result = llm(p);
  assert.ok(result.ok);
  assert.deepEqual(result.patch.pattern.chord, [24]);
});

test('Macro targets: unknown or non-float parameters are errors; amount and value are clamped', () => {
  for (const param of ['filter.bogus', 'voice.mode', 'voice.bendRange']) {
    const p = fresh();
    p.macros[0].targets = [{ param, amount: 10 }];
    assert.deepEqual(errors(llm(p)).map((x) => x.path), ['macros[0].targets[0].param']);
  }
  const p = fresh();
  p.macros[0].value = 3;
  p.macros[0].targets = [{ param: 'mod[2].amount', amount: 400 }];
  const result = llm(p);
  assert.ok(result.ok);
  assert.equal(result.patch.macros[0]!.value, 1);
  assert.equal(result.patch.macros[0]!.targets[0]!.amount, 100);
});

test('Pattern steps and chord items are clamped like any value', () => {
  const p = fresh();
  p.pattern.steps[0].gate = 500;
  p.pattern.root = 3;
  const result = imported(p);
  assert.ok(result.ok);
  assert.equal(result.patch.pattern.steps[0].gate, 200);
  assert.equal(result.patch.pattern.root, 24);
  assert.deepEqual(result.report.map((c) => c.path), ['pattern.root', 'pattern.steps[0].gate']);
});

test('the returned Patch is a new value: the input is never mutated', () => {
  const p = fresh();
  p.tempo = 1;
  const before = structuredClone(p);
  const result = llm(p);
  assert.ok(result.ok);
  assert.deepEqual(p, before);
  assert.notEqual(result.patch.engine, p.engine);
});

test('LLM path: items beyond the array limit are cut before validation, so a malformed one does not fail the Patch', () => {
  const p = fresh();
  p.pattern.steps = Array.from({ length: 20 }, () => structuredClone(p.pattern.steps[0]));
  p.pattern.steps[18] = { offset: 'x' };
  p.pattern.steps[19].gate = 9999;
  const result = llm(p);
  assert.ok(result.ok);
  assert.deepEqual(result.report.map((c) => c.path), ['pattern.steps']);
});

test('a missing key in a Macro does not hide errors in its siblings', () => {
  const p = fresh();
  delete p.macros[0].name;
  p.macros[1].targets = [{ param: 'nope', amount: 1 }];
  assert.deepEqual(errors(llm(p)).map((x) => x.path), ['macros[0].name', 'macros[1].targets[0].param']);
});
