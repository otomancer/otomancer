import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, definition, encodePatchBlob } from '../src/index.ts';

const layout = computeLayout(definition);
const offsetOf = (path: string) => layout.fields.find((f) => f.path === path)!.offset;
const view = (b: ArrayBuffer) => new DataView(b);

test('the default Patch blob has the generated size and carries schemaVersion and tempo', () => {
  const blob = encodePatchBlob(definition);
  assert.equal(blob.byteLength, layout.size);
  assert.equal(view(blob).getInt32(0, true), 1);
  assert.equal(view(blob).getFloat32(4, true), 120);
});

test('parameters are stored at their layout offsets, floats as float32 and enums as indices', () => {
  const v = view(encodePatchBlob(definition));
  assert.equal(v.getFloat32(offsetOf('oscA.level'), true), 80);
  assert.equal(v.getFloat32(offsetOf('ampEnv.release'), true), 300);
  assert.equal(v.getInt32(offsetOf('voice.bendRange'), true), 2);
  assert.equal(v.getInt32(offsetOf('oscA.table'), true), 0);
  assert.equal(v.getInt32(offsetOf('lfo1.retrigger'), true), 1); // a bool default of true is 1
});

test('Macros are empty and the Pattern is one default step', () => {
  const v = view(encodePatchBlob(definition));
  assert.equal(v.getFloat32(offsetOf('macros[0].value'), true), 0);
  assert.equal(v.getInt32(offsetOf('macros[0].targetCount'), true), 0);
  assert.equal(v.getInt32(offsetOf('macros[3].targets[7].param'), true), -1);
  assert.equal(v.getInt32(offsetOf('pattern.root'), true), 48);
  assert.equal(v.getInt32(offsetOf('pattern.stepCount'), true), 1);
  assert.equal(v.getFloat32(offsetOf('pattern.steps[0].velocity'), true), 100);
  assert.equal(v.getFloat32(offsetOf('pattern.steps[1].velocity'), true), 0);
});

test('overrides replace defaults; enum names resolve to their index', () => {
  const v = view(encodePatchBlob(definition, { 'oscA.octave': 1, 'oscA.table': 'bell', 'voice.level': -6 }));
  assert.equal(v.getInt32(offsetOf('oscA.octave'), true), 1);
  assert.equal(v.getInt32(offsetOf('oscA.table'), true), 15);
  assert.equal(v.getFloat32(offsetOf('voice.level'), true), -6);
});

test('an unknown override path or enum value is an error, never silently ignored', () => {
  assert.throws(() => encodePatchBlob(definition, { 'oscA.nope': 1 }), /unknown/);
  assert.throws(() => encodePatchBlob(definition, { 'oscA.table': 'not-a-table' }), /not-a-table/);
});
