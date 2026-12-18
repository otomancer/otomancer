import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeLayout, definition } from '../src/index.ts';

const layout = computeLayout(definition);
const at = (path: string) => {
  const f = layout.fields.find((x) => x.path === path);
  assert.ok(f, `no field ${path}`);
  return f;
};

test('the flat binary Patch is fixed-size and carries schemaVersion first', () => {
  assert.equal(layout.size, 940);
  assert.deepEqual(at('schemaVersion'), { path: 'schemaVersion', scalar: 'int32', offset: 0 });
  assert.equal(layout.schemaVersion, 1);
  assert.deepEqual(at('tempo'), { path: 'tempo', scalar: 'float32', offset: 4 });
});

test('Engine parameters follow in id order: floats are float32, int/enum/bool are int32', () => {
  assert.deepEqual(at('voice.mode'), { path: 'voice.mode', scalar: 'int32', offset: 8 });
  assert.deepEqual(at('voice.glide'), { path: 'voice.glide', scalar: 'float32', offset: 12 });
  assert.deepEqual(at('voice.bendRange'), { path: 'voice.bendRange', scalar: 'int32', offset: 20 });
  assert.deepEqual(at('lfo1.sync'), { path: 'lfo1.sync', scalar: 'int32', offset: 8 + 4 * definition.params.findIndex((p) => p.id === 'lfo1.sync') });
  assert.deepEqual(at('mod[5].amount'), { path: 'mod[5].amount', scalar: 'float32', offset: 264 });
});

test('Macros: 4 x (value, target count, 8 fixed target slots)', () => {
  assert.equal(at('macros[0].value').offset, 340);
  assert.equal(at('macros[0].targetCount').offset, 344);
  assert.equal(at('macros[0].targets[0].param').offset, 348);
  assert.deepEqual(at('macros[0].targets[7].amount'), { path: 'macros[0].targets[7].amount', scalar: 'float32', offset: 408 });
  assert.equal(at('macros[1].value').offset, 412);
  assert.equal(at('macros[3].targets[7].amount').offset, 340 + 3 * 72 + 68);
});

test('Pattern: chord padded to 6, steps padded to 16, both with stored lengths', () => {
  assert.equal(at('pattern.mode').offset, 628);
  assert.equal(at('pattern.chordLength').offset, 636);
  assert.equal(at('pattern.chord[0]').offset, 640);
  assert.equal(at('pattern.chord[5]').offset, 660);
  assert.equal(at('pattern.swing').scalar, 'float32');
  assert.equal(at('pattern.stepCount').offset, 680);
  assert.equal(at('pattern.steps[0].offset').offset, 684);
  assert.deepEqual(at('pattern.steps[15].probability'), { path: 'pattern.steps[15].probability', scalar: 'float32', offset: 936 });
  assert.equal(layout.fields.filter((f) => f.path.startsWith('pattern.chord[')).length, 6);
  assert.equal(layout.fields.filter((f) => /^pattern\.steps\[\d+\]\.gate$/.test(f.path)).length, 16);
});

test('every field is 4 bytes, aligned, in bounds and non-overlapping', () => {
  const sorted = [...layout.fields].sort((a, b) => a.offset - b.offset);
  sorted.forEach((f, i) => {
    assert.ok(f.scalar === 'int32' || f.scalar === 'float32');
    assert.equal(f.offset, i * 4, `${f.path} leaves a gap or overlaps`);
  });
  assert.equal(sorted.length * 4, layout.size);
});
