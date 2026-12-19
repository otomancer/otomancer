import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, decodePatchBlob, definition, encodePatchBlob, encodePatchJson, initPatch } from '../src/index.ts';

const layout = computeLayout(definition);
const offsetOf = (path: string) => layout.fields.find((f) => f.path === path)!.offset;
const view = (b: ArrayBuffer) => new DataView(b);

test('the Init Patch, encoded, is the default blob', () => {
  const init = initPatch(definition);
  assert.equal(init.name, 'Init');
  assert.deepEqual(new Uint8Array(encodePatchJson(definition, init)), new Uint8Array(encodePatchBlob(definition)));
});

test('the Init Patch has the documented container shape', () => {
  const init = initPatch(definition);
  assert.deepEqual(Object.keys(init), ['schemaVersion', 'name', 'tempo', 'engine', 'macros', 'pattern']);
  assert.equal(init.macros.length, 4);
  assert.equal(init.engine.mod.length, 6);
  assert.equal(init.engine.oscA.table, 'basic-shapes');
  assert.deepEqual(init.pattern.chord, [0]);
});

test('edited values land at their layout offsets: nested parameters, enums by name, mod slots, tempo', () => {
  const patch = structuredClone(initPatch(definition));
  patch.tempo = 90;
  patch.engine.voice.level = -6;
  patch.engine.oscA.table = 'bell';
  patch.engine.fx.delay.sync = true;
  patch.engine.mod[2] = { source: 'lfo1', destination: 'filter-cutoff', amount: 33 };
  const v = view(encodePatchJson(definition, patch));
  assert.equal(v.getFloat32(offsetOf('tempo'), true), 90);
  assert.equal(v.getFloat32(offsetOf('voice.level'), true), -6);
  assert.equal(v.getInt32(offsetOf('oscA.table'), true), definition.enums.wavetables.indexOf('bell'));
  assert.equal(v.getInt32(offsetOf('fx.delay.sync'), true), 1);
  assert.equal(v.getInt32(offsetOf('mod[2].source'), true), definition.enums.modSources.indexOf('lfo1'));
  assert.equal(v.getFloat32(offsetOf('mod[2].amount'), true), 33);
});

test('Macros and the Pattern are flattened with their lengths and the target param as its numeric id', () => {
  const patch = structuredClone(initPatch(definition));
  patch.macros[1] = { name: 'Bright', value: 0.5, targets: [{ param: 'filter.cutoff', amount: -40 }] };
  patch.pattern.mode = 'arp';
  patch.pattern.chord = [0, 7, 12];
  patch.pattern.steps = [
    { offset: 0, velocity: 90, gate: 50, probability: 100 },
    { offset: 5, velocity: 0, gate: 80, probability: 60 },
  ];
  const v = view(encodePatchJson(definition, patch));
  assert.equal(v.getFloat32(offsetOf('macros[1].value'), true), 0.5);
  assert.equal(v.getInt32(offsetOf('macros[1].targetCount'), true), 1);
  assert.equal(v.getInt32(offsetOf('macros[1].targets[0].param'), true), definition.params.find((p) => p.id === 'filter.cutoff')!.num);
  assert.equal(v.getFloat32(offsetOf('macros[1].targets[0].amount'), true), -40);
  assert.equal(v.getInt32(offsetOf('pattern.mode'), true), 1);
  assert.equal(v.getInt32(offsetOf('pattern.chordLength'), true), 3);
  assert.equal(v.getInt32(offsetOf('pattern.chord[2]'), true), 12);
  assert.equal(v.getInt32(offsetOf('pattern.stepCount'), true), 2);
  assert.equal(v.getInt32(offsetOf('pattern.steps[1].offset'), true), 5);
  assert.equal(v.getFloat32(offsetOf('pattern.steps[1].probability'), true), 60);
});

test('a partial Patch takes the defaults for what it omits; unknown keys and bad values throw', () => {
  const partial = { schemaVersion: 1, engine: { voice: { level: -3 } } };
  const v = view(encodePatchJson(definition, partial));
  assert.equal(v.getFloat32(offsetOf('voice.level'), true), -3);
  assert.equal(v.getFloat32(offsetOf('oscA.level'), true), 80);
  assert.throws(() => encodePatchJson(definition, { engine: { voice: { loudness: 1 } } }), /voice\.loudness/);
  assert.throws(() => encodePatchJson(definition, { engine: { oscA: { table: 'nope' } } }), /oscA\.table/);
  assert.throws(() => encodePatchJson(definition, { surprise: 1 }), /surprise/);
});

test('decoding a binary Patch gives back the Patch that was encoded, with the supplied names', () => {
  const patch = structuredClone(initPatch(definition));
  patch.name = 'Round trip';
  patch.tempo = 97.5;
  patch.engine.oscA.table = 'bell';
  patch.engine.oscA.level = 33.3;
  patch.engine.fx.delay.sync = true;
  patch.engine.mod[1] = { source: 'lfo2', destination: 'pan', amount: -12.5 };
  patch.macros[2] = { name: 'Bright', value: 0.4, targets: [{ param: 'filter.cutoff', amount: 25 }, { param: 'fx.reverb.mix', amount: -50 }] };
  patch.pattern.mode = 'arp';
  patch.pattern.chord = [0, 4, 7];
  patch.pattern.steps = [{ offset: 0, velocity: 100, gate: 50, probability: 100 }, { offset: 12, velocity: 70, gate: 25, probability: 80 }];
  const decoded = decodePatchBlob(definition, encodePatchJson(definition, patch), { name: 'Round trip', macroNames: ['', '', 'Bright', ''] });
  assert.deepEqual(decoded, patch);
});

test('decoding refuses a blob of the wrong size', () => {
  assert.throws(() => decodePatchBlob(definition, new ArrayBuffer(8), { name: 'x', macroNames: [] }), /bytes/);
});
