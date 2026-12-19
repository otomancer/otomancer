// Render checks on every Patch (Init, fixtures, and the factory asset once it exists): no NaN, non-silent, no
// clipping (true peak <= 0 dBTP), -18 LUFS +- 1 on the standard loudness test signal. Needs build/core/llm_render.
import { LOUDNESS_TARGET_LUFS, LOUDNESS_TOLERANCE_LU, checkedPatches, runNative } from './lib/render.ts';

let failed = 0;
for (const { name, patch } of checkedPatches()) {
  const r = runNative(patch, ['--check', '--expect-lufs', String(LOUDNESS_TARGET_LUFS), '--tolerance', String(LOUDNESS_TOLERANCE_LU)]);
  const report = r.report;
  if (!report || r.status !== 0) failed++;
  const fmt = (v: number | null | undefined) => (v == null ? 'n/a' : v.toFixed(2));
  console.log(
    `${r.status === 0 ? 'ok  ' : 'FAIL'} ${name}: ${fmt(report?.lufs)} LUFS, ${fmt(report?.truePeakDbtp)} dBTP` +
      (report?.failures?.length ? ` -- ${report.failures.join('; ')}` : r.status > 1 ? ` -- ${r.stderr.trim()}` : ''),
  );
}
process.exit(failed ? 1 : 0);
