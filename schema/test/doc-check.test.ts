import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkDocAgainstDefinition, definition } from '../src/index.ts';
import type { Definition, ParamSpec } from '../src/index.ts';

const docPath = fileURLToPath(new URL('../../docs/patch-schema.md', import.meta.url));
const doc = readFileSync(docPath, 'utf8');

const withParam = (id: string, patch: Record<string, unknown>): Definition => ({
  ...definition,
  params: definition.params.map((p) => (p.id === id ? ({ ...p, ...patch } as ParamSpec) : p)),
});

test('docs/patch-schema.md and the definition agree', () => {
  assert.deepEqual(checkDocAgainstDefinition(doc, definition), []);
});

test('a changed range in the definition is reported', () => {
  const problems = checkDocAgainstDefinition(doc, withParam('filter.cutoff', { max: 20001 }));
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /filter\.cutoff/);
});

test('a changed default, curve, unit or meaning in the definition is reported', () => {
  for (const patch of [{ default: 11999 }, { curve: 'lin' }, { unit: 'kHz' }, { meaning: 'Something else.' }]) {
    const problems = checkDocAgainstDefinition(doc, withParam('filter.cutoff', patch));
    assert.equal(problems.length, 1, JSON.stringify(patch));
  }
});

test('an enum value missing from the definition is reported', () => {
  const trimmed = definition.params.map((p) =>
    p.id === 'voice.mode' && p.type === 'enum' ? { ...p, values: ['poly', 'mono'] } : p,
  ) as ParamSpec[];
  const problems = checkDocAgainstDefinition(doc, { ...definition, params: trimmed });
  assert.match(problems.join('\n'), /voice\.mode/);
});

test('a parameter added to or removed from the definition is reported', () => {
  const removed = checkDocAgainstDefinition(doc, { ...definition, params: definition.params.slice(0, -1) });
  assert.match(removed.join('\n'), /fx\.tone\.tilt/);
  const extra = { ...definition.params[0]!, id: 'voice.extra' } as ParamSpec;
  const added = checkDocAgainstDefinition(doc, { ...definition, params: [...definition.params, extra] });
  assert.match(added.join('\n'), /voice\.extra/);
});

test('a change made in the document is reported too', () => {
  const edited = doc.replace('| `ampEnv.sustain` | float | 0–100 |', '| `ampEnv.sustain` | float | 0–90 |');
  assert.notEqual(edited, doc);
  const problems = checkDocAgainstDefinition(edited, definition);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /ampEnv\.sustain/);
});

test('changes to shared tables, Macros, Tempo and Pattern are reported', () => {
  const cases: [string, string, RegExp][] = [
    ['| `bell` |', '| `bells` |', /wavetables/],
    ['`1/32`, `1/16T`, `1/16`', '`1/32`, `1/16`, `1/16T`', /divisions/],
    ['| `amp` | ±100 % gain (tremolo) |', '| `ampl` | ±100 % gain (tremolo) |', /modDestinations/],
    ['| `tempo` | float | 40–240 |', '| `tempo` | float | 40–250 |', /tempo/],
    ['1–6 items, each 0–24', '1–7 items, each 0–24', /pattern\.chord/],
    ['| `name` | string | 1–24 characters', '| `name` | string | 1–32 characters', /macros\.name/],
    ['| `targets` | array | 0–8 items', '| `targets` | array | 0–9 items', /macros\.targets/],
    ['"schemaVersion": 1', '"schemaVersion": 2', /schemaVersion/],
    ['## Parameters (83)', '## Parameters (84)', /83|84/],
    ['### voice (6)', '### voice (7)', /voice/],
  ];
  for (const [from, to, expected] of cases) {
    const edited = doc.replace(from, to);
    assert.notEqual(edited, doc, from);
    const problems = checkDocAgainstDefinition(edited, definition);
    assert.ok(problems.length >= 1 && expected.test(problems.join('\n')), `${from}: ${problems.join(' | ')}`);
  }
});

const expectProblem = (edited: string, from: string, expected: RegExp) => {
  assert.notEqual(edited, doc, from);
  const problems = checkDocAgainstDefinition(edited, definition);
  assert.ok(problems.length >= 1 && expected.test(problems.join('\n')), `${from}: ${problems.join(' | ')}`);
};

test('the mod destination full-scale column is compared', () => {
  expectProblem(doc.replace('| `pan` | full left/right |', '| `pan` | half left/right |'), 'pan', /pan/);
  expectProblem(doc.replace('| `lfo1-rate` | ±4 oct', '| `lfo1-rate` | ±3 oct'), 'lfo1-rate', /lfo1-rate/);
  const changed: Definition = {
    ...definition,
    modDestinationFullScale: { ...definition.modDestinationFullScale, fm: '±50 % of `oscA.fm` range' },
  };
  assert.match(checkDocAgainstDefinition(doc, changed).join('\n'), /fm/);
});

test('the Pattern chord default, unit and the default step are compared', () => {
  expectProblem(doc.replace('| `[0]` | Stored chord', '| `[0, 7]` | Stored chord'), 'chord default', /pattern\.chord/);
  expectProblem(doc.replace('each 0–24 | st |', 'each 0–24 | ct |'), 'chord unit', /pattern\.chord/);
  expectProblem(doc.replace('| one default step |', '| two default steps |'), 'steps default', /pattern\.steps/);
  const changed: Definition = { ...definition, pattern: { ...definition.pattern, chord: { ...definition.pattern.chord, default: [0, 7] } } };
  assert.match(checkDocAgainstDefinition(doc, changed).join('\n'), /pattern\.chord/);
});

test('the Macro targets length bounds and the target rule are compared', () => {
  expectProblem(doc.replace('| `targets` | array | 0–8 items', '| `targets` | array | 1–8 items'), 'targets min', /macros\.targets/);
  expectProblem(doc.replace('no `int`, enum or bool', 'including `int`'), 'param rule', /macros\.targetRule/);
  expectProblem(doc.replace('Parameter moved. Unique within one Macro.', 'Parameter moved.'), 'unique rule', /macros\.targetRule/);
  const changed: Definition = { ...definition, macros: { ...definition.macros, target: { paramType: 'int', unique: false } } };
  assert.match(checkDocAgainstDefinition(doc, changed).join('\n'), /macros\.targetRule/);
});

test('a malformed row in a parameter table fails instead of being skipped', () => {
  const row = '| `ampEnv.sustain` | float | 0–100 | % | lin | 80 | Level held while the key is down. |';
  assert.ok(doc.includes(row));
  expectProblem(doc.replace(row, '| `ampEnv.sustain` | float | 0–100 | % | 80 | Level held while the key is down. |'), 'missing cell', /malformed.*ampEnv\.sustain/);
  expectProblem(doc.replace(row, row.replace('0–100', 'zero to 100')), 'bad range', /malformed.*ampEnv\.sustain/);
  expectProblem(doc.replace(row, row.replace('float', 'double')), 'bad type', /malformed.*ampEnv\.sustain/);
  expectProblem(doc.replace(row, row.replace('| 80 |', '| eighty |')), 'bad default', /malformed.*ampEnv\.sustain/);
});
