import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, encodePatchBlob, initPatch } from '@otomancer/schema';
import { loadFactory, loadInit } from '../src/factory/factory.ts';
import { patchToBlob, validatePatch } from '../src/validation/validate.ts';

test('the bundled asset holds Init as factory:init, all defaults, and passes the factory rules', () => {
  const entries = loadFactory();
  assert.equal(entries[0]!.id, 'factory:init');
  assert.deepEqual(loadInit().patch, initPatch(definition));
});

test('a factory Patch that needs any correction or has a structural error is refused', () => {
  const clamped = structuredClone(initPatch(definition));
  clamped.tempo = 1000;
  assert.throws(() => loadFactory([{ id: 'factory:bad', patch: clamped }]), /factory:bad.*correction/);
  const duplicate = structuredClone(initPatch(definition));
  duplicate.pattern.chord = [0, 0];
  assert.throws(() => loadFactory([{ id: 'factory:dup', patch: duplicate }]), /factory:dup.*pattern\.chord\[1\]/);
});

test('the validated Init converts to the same blob as the engine defaults', () => {
  const blob = patchToBlob(definition, loadInit().patch);
  assert.deepEqual(new Uint8Array(blob), new Uint8Array(encodePatchBlob(definition)));
});

test('a JSON Patch converts to the binary struct: enums to indices, arrays padded', () => {
  const p = structuredClone(initPatch(definition));
  p.engine.oscA.table = definition.enums.wavetables[3]!;
  p.pattern.chord = [0, 7];
  p.pattern.steps.push({ offset: 5, velocity: 50, gate: 80, probability: 60 });
  p.macros[1].targets = [{ param: 'filter.cutoff', amount: 25 }];
  const result = validatePatch(definition, p, 'import');
  assert.ok(result.ok);
  const blob = patchToBlob(definition, result.patch);
  const expected = encodePatchBlob(definition, {
    'oscA.table': 3,
    'pattern.chordLength': 2,
    'pattern.chord[1]': 7,
    'pattern.stepCount': 2,
    'pattern.steps[1].offset': 5,
    'pattern.steps[1].velocity': 50,
    'pattern.steps[1].gate': 80,
    'pattern.steps[1].probability': 60,
    'macros[1].targetCount': 1,
    'macros[1].targets[0].param': definition.params.find((d) => d.id === 'filter.cutoff')!.num,
    'macros[1].targets[0].amount': 25,
  });
  assert.deepEqual(new Uint8Array(blob), new Uint8Array(expected));
  assert.equal(blob.byteLength, expected.byteLength);
});

test('every file in content/factory is in the asset and passes the factory rules', async () => {
  const { readdirSync } = await import('node:fs');
  const dir = new URL('../../content/factory/', import.meta.url);
  const slugs = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => `factory:${f.replace(/\.json$/, '')}`);
  assert.deepEqual(loadFactory().map((e) => e.id).sort(), slugs.sort());
});
