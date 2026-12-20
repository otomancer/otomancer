// Capture against the live Morph (docs/testing.md, Morph and Capture): at 0.25, 0.5 and 0.75 the render of the Capture matches
// the live render within -60 dB residual, on pairs of Patches. The pairs are the factory Patches plus the Patches the native
// render checks use, until the factory batch (ticket 30) is bundled. Runs on the real core through the worklet's own `Core`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { definition, encodePatchJson } from '@otomancer/schema';
import { Core } from '../src/engine/core.ts';
import { loadFactory } from '../src/factory/factory.ts';
import { compileCore } from './support/wasm.ts';

const module = compileCore();
const SR = 48000;
const BLOCK = 128;

const patchDir = fileURLToPath(new URL('../../core/tests/patches/', import.meta.url));
const named: { name: string; blob: ArrayBuffer }[] = [
  ...loadFactory().map((f) => ({ name: f.id, blob: encodePatchJson(definition, f.patch) })),
  ...readdirSync(patchDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ name: f, blob: encodePatchJson(definition, JSON.parse(readFileSync(patchDir + f, 'utf8'))) })),
];

function render(core: Core, seconds: number): Float32Array {
  const frames = Math.round((seconds * SR) / BLOCK) * BLOCK;
  const out = new Float32Array(frames);
  const right = new Float32Array(BLOCK);
  for (let at = 0; at < frames; at += BLOCK) core.process(out.subarray(at, at + BLOCK), right, BLOCK);
  return out;
}

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

function residualDb(a: ArrayBuffer, b: ArrayBuffer, position: number): number {
  const live = new Core(module, SR);
  live.seed(7);
  assert.equal(live.loadPatch(0, a.slice(0)), 0);
  assert.equal(live.loadPatch(1, b.slice(0)), 0);
  assert.equal(live.morphEngage(), true);
  live.morphPositionNow(position); // no glide, so free-running LFOs have the history of a constant Patch, like the Capture's
  render(live, 0.1);
  const captured = live.capture()!;
  live.noteOn(60, 100);
  const heard = render(live, 1);

  const frozen = new Core(module, SR);
  frozen.seed(7);
  assert.equal(frozen.loadPatch(0, captured.patch), 0);
  render(frozen, 0.1); // the same silent lead-in, so free-running LFOs are at the same phase
  frozen.noteOn(60, 100);
  const again = render(frozen, 1);

  const diff = new Float32Array(heard.length);
  for (let i = 0; i < diff.length; i++) diff[i] = heard[i]! - again[i]!;
  const reference = rms(heard);
  assert.ok(reference > 1e-4, 'the live render sounds');
  return 20 * Math.log10(Math.max(rms(diff), 1e-12) / reference);
}

test('a Capture sounds like the live Morph at 0.25, 0.5 and 0.75, within -60 dB, on every pair', () => {
  assert.ok(named.length >= 6);
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      for (const position of [0.25, 0.5, 0.75]) {
        const db = residualDb(named[i]!.blob, named[j]!.blob, position);
        assert.ok(db <= -60, `${named[i]!.name} x ${named[j]!.name} at ${position}: residual ${db.toFixed(1)} dB`);
      }
    }
  }
});
