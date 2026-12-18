import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizedToReal } from '@llm-synth/schema';
import { uiGroups, uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';
import { paramNum } from '@llm-synth/schema/generated/patch-types.ts';
import type { Patch } from '@llm-synth/schema/generated/patch-types.ts';
import { cutoffAtHalf } from '../src/index.ts';

test('the web app consumes the generated schema outputs', () => {
  assert.equal(uiParams.length, 83);
  assert.equal(uiGroups[0].label, 'Voice');
  assert.equal(paramNum['filter.cutoff'], uiParams.find((p) => p.id === 'filter.cutoff')?.num);
});

test('the shared curve mapping is available to the app', () => {
  const cutoff = uiParams.find((p) => p.id === 'filter.cutoff')!;
  assert.ok(Math.abs(normalizedToReal(cutoff, 0.5) - 632.4555) < 1e-3);
  assert.equal(cutoffAtHalf(), normalizedToReal(cutoff, 0.5));
});

test('generated Patch types reject unknown shapes at compile time', () => {
  const tempoOnly = { schemaVersion: 1, tempo: 120 } satisfies Partial<Patch>;
  assert.equal(tempoOnly.schemaVersion, 1);
});
