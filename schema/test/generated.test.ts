import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { computeLayout, definition, llmJsonSchema } from '../src/index.ts';
import { writeGenerated } from '../src/cli.ts';

const outDir = mkdtempSync(join(tmpdir(), 'otomancer-gen-'));
const written = writeGenerated(definition, outDir);

test('the generator writes the C++ header, TS types, UI metadata, both LLM-facing schemas and the mapping fixture', () => {
  assert.deepEqual(readdirSync(outDir).sort(), ['llm-schemas.json', 'mapping-fixture.txt', 'messages', 'patch-types.ts', 'patch_schema.h', 'ui-metadata.ts']);
  assert.deepEqual([...written].map((n) => n.split('/')[0]).filter((n, i, a) => a.indexOf(n) === i).sort(), readdirSync(outDir).sort());
  assert.match(readFileSync(join(outDir, 'patch_schema.h'), 'utf8'), /kParamCount = 83/);
});

test('generation is deterministic', () => {
  const again = mkdtempSync(join(tmpdir(), 'otomancer-gen-'));
  writeGenerated(definition, again);
  for (const name of written) {
    assert.equal(readFileSync(join(again, name), 'utf8'), readFileSync(join(outDir, name), 'utf8'), name);
  }
});

test('UI metadata lists every parameter with label, unit, curve and group', async () => {
  const ui = await import(pathToFileURL(join(outDir, 'ui-metadata.ts')).href);
  assert.equal(ui.uiParams.length, 83);
  const cutoff = ui.uiParams.find((p: { id: string }) => p.id === 'filter.cutoff');
  assert.deepEqual(
    { label: cutoff.label, unit: cutoff.unit, curve: cutoff.curve, group: cutoff.group, min: cutoff.min, max: cutoff.max },
    { label: 'Cutoff', unit: 'Hz', curve: 'log', group: 'filter', min: 20, max: 20000 },
  );
  const fadeIn = ui.uiParams.find((p: { id: string }) => p.id === 'lfo1.fadeIn');
  assert.equal(fadeIn.label, 'Fade in');
  const slot = ui.uiParams.find((p: { id: string }) => p.id === 'mod[2].amount');
  assert.equal(slot.group, 'mod[2]');
  assert.deepEqual(ui.uiGroups.map((g: { id: string }) => g.id).slice(0, 4), ['voice', 'oscA', 'oscB', 'noise']);
  assert.equal(ui.uiGroups.find((g: { id: string }) => g.id === 'oscA').label, 'Osc A');
  assert.equal(ui.uiTempo.unit, 'BPM');
  assert.equal(ui.uiMacro.targetCapacity, 8);
  assert.equal(ui.uiPattern.chordCapacity, 6);
  assert.equal(ui.uiPattern.stepCapacity, 16);
});

test('TS types name every parameter id and enumeration', async () => {
  const types = await import(pathToFileURL(join(outDir, 'patch-types.ts')).href);
  assert.equal(types.schemaVersion, 1);
  assert.equal(Object.keys(types.paramNum).length, 83);
  assert.equal(types.paramNum['voice.mode'], 0);
  assert.equal(types.paramNum['fx.tone.tilt'], 82);
  assert.equal(types.floatParamIds.length, 52);
  assert.equal(types.wavetables.length, 32);
  assert.deepEqual(types.macroLimits, { count: 4, maxTargets: 8, nameMin: 1, nameMax: 24 });
});

test('the LLM-facing schemas are generated for both shapes', () => {
  const schemas = JSON.parse(readFileSync(join(outDir, 'llm-schemas.json'), 'utf8'));
  assert.deepEqual(Object.keys(schemas), ['arrays', 'fixed']);
  assert.deepEqual(schemas.arrays, llmJsonSchema(definition, 'arrays'));
  assert.deepEqual(schemas.fixed, llmJsonSchema(definition, 'fixed'));
});

test('the C++ header lists the blob size of every recorded schemaVersion', () => {
  assert.match(readFileSync(join(outDir, 'patch_schema.h'), 'utf8'), new RegExp(`kBlobSizes\\[1\\] = \\{ ${computeLayout(definition).size} \\};`));
});
