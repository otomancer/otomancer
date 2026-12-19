import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coverOf } from '../src/state/cover.ts';
import { loadInit } from '../src/factory/factory.ts';

/** A stored Patch with the given Engine values, as nested objects; everything else is left out. */
const patch = (engine: Record<string, unknown>) => ({ engine });

test('the same Patch gives the same cover', () => {
  assert.deepEqual(coverOf(structuredClone(loadInit().patch)), coverOf(loadInit().patch));
});

test('the cover is drawn from the sound: not from the name, the Macros, the Pattern or the Tempo', () => {
  const p = loadInit().patch;
  const renamed = { ...p, name: 'Other', tempo: 200, macros: [], pattern: undefined };
  assert.deepEqual(coverOf(renamed), coverOf(p));
});

test('table A sets the background hue and table B the wave hue', () => {
  const a = coverOf(patch({ oscA: { table: 'basic-shapes' }, oscB: { table: 'pulse-width' } }));
  assert.equal(a.hue, 0);
  assert.equal(a.waveHue, 138);
  assert.equal(coverOf(patch({ oscA: { table: 'saw-sync' } })).hue, 275);
});

test('table position moves the orb across, cutoff lifts it', () => {
  const low = coverOf(patch({ oscA: { position: 0 }, filter: { cutoff: 20 } }));
  const high = coverOf(patch({ oscA: { position: 100 }, filter: { cutoff: 20000 } }));
  assert.deepEqual([low.orb.x, low.orb.y], [10, 30]);
  assert.deepEqual([high.orb.x, high.orb.y], [90, 10]);
});

test('reverb mix adds rings and reverb size spreads them', () => {
  const dry = coverOf(patch({ fx: { reverb: { mix: 0 } } }));
  const small = coverOf(patch({ fx: { reverb: { mix: 100, size: 0 } } }));
  const large = coverOf(patch({ fx: { reverb: { mix: 100, size: 100 } } }));
  assert.equal(dry.rings.length, 0);
  assert.equal(small.rings.length, 4);
  assert.ok(large.rings[3]!.r > small.rings[3]!.r);
});

test('noise adds speckles', () => {
  assert.equal(coverOf(patch({ noise: { level: 0 } })).speckles.length, 0);
  assert.equal(coverOf(patch({ noise: { level: 100 } })).speckles.length, 20);
});

test('resonance, attack and tone change the drawing', () => {
  const base = coverOf(patch({}));
  assert.notEqual(coverOf(patch({ filter: { resonance: 100 } })).wave, base.wave);
  assert.notEqual(coverOf(patch({ ampEnv: { attack: 20000 } })).wave, base.wave);
  assert.notEqual(coverOf(patch({ fx: { tone: { tilt: 6 } } })).lightness, base.lightness);
});

test('a missing or unusable value counts as the default, so any stored Patch has a cover', () => {
  const plain = coverOf({});
  assert.deepEqual(coverOf(patch({ oscA: { table: 'nope', position: 'x' }, filter: { cutoff: Number.NaN } })), plain);
  assert.deepEqual(coverOf(patch({ oscA: { position: 500 } })), coverOf(patch({ oscA: { position: 100 } })));
});
