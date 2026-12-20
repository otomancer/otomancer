// The app's loudness measurement (web/src/loudness) against the render tool it ports (core/tools/render): the same Patch
// must read the same loudness, so the correction in the app and `pnpm eval` agree. Needs build/core/llm_render and
// build/wasm/otomancer_core.wasm, like check:parity.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, initPatch } from '../../schema/src/index.ts';
import type { PatchJson } from '../../schema/src/index.ts';
import { measurePatch, renderSignal, signalFor, SAMPLE_RATE } from '../../web/src/loudness/measure.ts';
import { parseResolvedScript } from '../lib/parity.ts';
import { checkedPatches, nativeRender, root, runNative, wasmPath } from '../lib/render.ts';

/** The tolerance the app and the evaluation agree within. The residual of the two renders is below −80 dB, so what is left is float arithmetic. */
export const LUFS_TOLERANCE_LU = 0.05;
export const PEAK_TOLERANCE_DB = 0.1;

const ready = existsSync(nativeRender) && existsSync(wasmPath);
const wasm = ready ? new WebAssembly.Module(readFileSync(wasmPath)) : null;

/** The Patches of the last evaluation run that matter here: one with a Pattern, one without, and a loud and a very quiet one. */
function runPatches(): { name: string; patch: unknown }[] {
  const dir = join(root, 'eval/runs/2026-12-20_gpt-6.2-sol_run0/patches');
  if (!existsSync(dir)) return [];
  return ['slot-04_v1', 'slot-02_v1', 'slot-15_v2', 'slot-06_v1', 'slot-09_v3'].filter((n) => existsSync(join(dir, `${n}.json`))).map((name) => ({ name: `run0:${name}`, patch: JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8')).patch }));
}

test('the measurement agrees with the render tool on Init, the fixtures, the factory and Patches of a real run', { skip: !ready && 'build the native tool and the WASM core first' }, async () => {
  const patches = [...checkedPatches(), ...runPatches()];
  assert.ok(patches.some((p) => p.name.startsWith('run0:')) || !existsSync(join(root, 'eval/runs')), 'the run Patches are part of the comparison');
  for (const { name, patch } of patches) {
    const native = runNative(patch).report!;
    const ours = await measurePatch(wasm!, patch as PatchJson);
    assert.ok(native.lufs !== null && ours.lufs !== null ? Math.abs(native.lufs - ours.lufs) <= LUFS_TOLERANCE_LU : native.lufs === ours.lufs, `${name}: ${native.lufs} LUFS native, ${ours.lufs} in the app`);
    assert.ok(native.truePeakDbtp !== null && ours.truePeakDbtp !== null ? Math.abs(native.truePeakDbtp - ours.truePeakDbtp) <= PEAK_TOLERANCE_DB : native.truePeakDbtp === ours.truePeakDbtp, `${name}: ${native.truePeakDbtp} dBTP native, ${ours.truePeakDbtp} in the app`);
    assert.equal(ours.nonFinite, native.nonFinite, name);
  }
});

test('the test signal and the tail are the render tool\'s own, frame for frame', { skip: !ready && 'build the native tool and the WASM core first' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-signal-'));
  try {
    const plain = initPatch(definition) as PatchJson;
    const patterned = { ...(initPatch(definition) as PatchJson), tempo: 73, pattern: { ...(initPatch(definition) as PatchJson).pattern, mode: 'arp' } } as PatchJson;
    const clamped = { ...patterned, tempo: 40 } as PatchJson;
    for (const patch of [plain, patterned, clamped]) {
      const script = join(dir, 'script.txt');
      assert.equal(runNative(patch, ['--sample-rate', String(SAMPLE_RATE), '--write-script', script]).status, 0);
      const native = parseResolvedScript(readFileSync(script, 'utf8'));
      const ours = signalFor(patch);
      assert.deepEqual(ours.events, native.events.map((e) => ({ frame: e.frame, kind: e.kind, note: e.note, velocity: e.velocity })).filter((e) => e.kind !== 'stop'));
      // The resolved script's length is the whole render, tail included: the same tail rule must end it on the same frame.
      const rendered = await renderSignal(wasm!, patch, ours);
      assert.equal(rendered.left.length, native.frames);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
