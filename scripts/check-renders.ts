// Render checks on every Patch (Init, fixtures, and the factory asset once it exists): no NaN, non-silent, no
// clipping (true peak <= 0 dBTP), -18 LUFS +- 1 on the standard loudness test signal. The loudness reference is the
// factory's 48 kHz calibration; at 192 kHz only the first three are checked, because the level of some Patches moves
// with the rate (white noise has a fixed level per sample; strong FM aliases at 48 kHz and does not at 192 kHz).
// Needs build/core/llm_render.
import { LOUDNESS_TARGET_LUFS, LOUDNESS_TOLERANCE_LU, checkedPatches, runNative } from './lib/render.ts';

let failed = 0;
const jobs = [48000, 192000].flatMap((sampleRate) =>
  checkedPatches().map(({ name, patch }) => ({ name: `${name} @ ${sampleRate} Hz`, patch, sampleRate })),
);
for (const { name, patch, sampleRate } of jobs) {
  const loudness = sampleRate === 48000 ? ['--expect-lufs', String(LOUDNESS_TARGET_LUFS), '--tolerance', String(LOUDNESS_TOLERANCE_LU)] : [];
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
