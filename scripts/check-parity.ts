// Native <-> WASM parity on every Patch the render checks cover (Init, fixtures, and the factory asset once it
// exists): residual <= -80 dB relative to the signal, over the whole render and over its worst 4096-frame window. Needs build/core/llm_render and build/wasm/otomancer_core.wasm.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, initPatch } from '../schema/src/index.ts';
import { PARITY_LIMIT_DB, readWavFloat32, renderWasm, residualDb, worstWindowResidualDb } from './lib/parity.ts';
import { checkedPatches, runNative, wasmPath } from './lib/render.ts';

if (!existsSync(wasmPath)) {
  console.error(`${wasmPath} is missing: run "pnpm build:wasm" first`);
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), 'llm-parity-'));
let failed = 0;

function residualFor(patch: unknown, sampleRate: number): { total: number; worstWindow: number } {
  const wav = join(dir, 'native.wav');
  const script = join(dir, 'script.txt');
  const native = runNative(patch, ['--sample-rate', String(sampleRate), '--out', wav, '--write-script', script]);
  if (native.status !== 0) throw new Error(`native render failed: ${native.stderr}`);
  const reference = readWavFloat32(wav);
  const wasm = renderWasm(patch, readFileSync(script, 'utf8'), sampleRate);
  return { total: residualDb(reference, wasm), worstWindow: worstWindowResidualDb(reference, wasm) };
}

try {
  // Every Patch at 48 kHz and at 192 kHz; Init also at the other rates up to the ends of the supported range.
  const jobs = [48000, 192000].flatMap((sampleRate) => checkedPatches().map((p) => ({ name: p.name, patch: p.patch, sampleRate })));
  for (const sampleRate of [44100, 96000, 176400]) jobs.push({ name: 'init', patch: initPatch(definition), sampleRate });
  for (const job of jobs) {
    const { total, worstWindow } = residualFor(job.patch, job.sampleRate);
    const ok = total <= PARITY_LIMIT_DB && worstWindow <= PARITY_LIMIT_DB;
    if (!ok) failed++;
    const fmt = (db: number) => (db === -Infinity ? '-inf' : db.toFixed(1));
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${job.name} @ ${job.sampleRate} Hz: residual ${fmt(total)} dB, worst window ${fmt(worstWindow)} dB (limit ${PARITY_LIMIT_DB})`);
  }

  // The comparison must be able to fail: a different Patch, rendered by WASM, must land far above the limit.
  const other = structuredClone(initPatch(definition));
  other.engine.oscA.octave = 1;
  const wav = join(dir, 'self.wav');
  const script = join(dir, 'self.txt');
  runNative(initPatch(definition), ['--out', wav, '--write-script', script]);
  const mismatch = residualDb(readWavFloat32(wav), renderWasm(other, readFileSync(script, 'utf8'), 48000));
  if (mismatch <= PARITY_LIMIT_DB) {
    failed++;
    console.log(`FAIL self-check: a different Patch gave ${mismatch.toFixed(1)} dB, the comparison cannot detect a mismatch`);
  } else {
    console.log(`ok   self-check: a different Patch is detected (${mismatch.toFixed(1)} dB)`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
