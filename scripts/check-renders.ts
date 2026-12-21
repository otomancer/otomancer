// Render checks on every Patch (Init, fixtures, and the factory asset once it exists): no NaN, non-silent, no
// clipping (true peak <= 0 dBTP), -18 LUFS +- 1 on the standard loudness test signal. The loudness reference is the
// factory's 48 kHz calibration and holds at every rate (the core's noise level does not depend on the rate). The
// exception is strong FM, which aliases at 48 kHz and does not at 192 kHz: the two Patches listed below keep their
// 48 kHz loudness window and are checked at 192 kHz for non-silence, finite samples and no clipping only.
// Needs build/core/llm_render.
import { LOUDNESS_TARGET_LUFS, LOUDNESS_TOLERANCE_LU, checkedPatches, runNative } from './lib/render.ts';

// Factory Patches whose 48 kHz loudness includes FM aliasing (docs/testing.md): no loudness window at 192 kHz.
const FM_ALIASING_AT_48K = new Set(['factory:midnight-chandelier', 'factory:sporelight-planet']);

let failed = 0;
const jobs = [48000, 192000].flatMap((sampleRate) =>
  checkedPatches().map(({ name, patch }) => ({ patchName: name, name: `${name} @ ${sampleRate} Hz`, patch, sampleRate })),
);
for (const { patchName, name, patch, sampleRate } of jobs) {
  const loudness = sampleRate !== 48000 && FM_ALIASING_AT_48K.has(patchName) ? [] : ['--expect-lufs', String(LOUDNESS_TARGET_LUFS), '--tolerance', String(LOUDNESS_TOLERANCE_LU)];
  const r = runNative(patch, ['--sample-rate', String(sampleRate), '--check', ...loudness]);
  const report = r.report;
  if (!report || r.status !== 0) failed++;
  const fmt = (v: number | null | undefined) => (v == null ? 'n/a' : v.toFixed(2));
  console.log(
    `${r.status === 0 ? 'ok  ' : 'FAIL'} ${name}: ${fmt(report?.lufs)} LUFS, ${fmt(report?.truePeakDbtp)} dBTP` +
      (report?.failures?.length ? ` -- ${report.failures.join('; ')}` : r.status > 1 ? ` -- ${r.stderr.trim()}` : ''),
  );
}
process.exit(failed ? 1 : 0);
