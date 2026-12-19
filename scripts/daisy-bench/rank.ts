// Picks the "heaviest factory Patch" for the Daisy benchmark by a documented, scripted criterion:
//
//   the factory Patch with the highest NATIVE render cost for the benchmark's fixed note script at 8 voices
//   (median over repeats of the `voices-8` run of llm_bench, nanoseconds per sample over the measuring window),
//   among the Patches that really reach 8 sounding voices (a mono or legato Patch cannot be the 8-voice worst case).
//
// Native cost is a proxy: the ranking can differ on the Cortex-M7 (no SIMD, SDRAM-resident delay lines). When the two
// leaders are within CLOSE_SHARE of each other the selection says so, and the owner can run the other one with `--patch`.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReport } from './report.ts';
import { formatResolvedScript, type NoteScript } from './script.ts';

export const CLOSE_SHARE = 0.05;

export interface Candidate {
  id: string;
  /** Median native nanoseconds per sample of the voices-8 run. */
  nsPerSample: number;
  peakVoices: number;
}

export interface Selection {
  chosen: Candidate;
  ranking: Candidate[];
  warnings: string[];
}

export function pickHeaviest(candidates: Candidate[]): Selection {
  const eligible = candidates.filter((c) => c.peakVoices >= 8);
  if (eligible.length === 0) throw new Error('no factory Patch reaches 8 sounding voices on the note script');
  const ranking = [...eligible].sort((a, b) => b.nsPerSample - a.nsPerSample || a.id.localeCompare(b.id));
  const warnings: string[] = [];
  for (const c of candidates) if (c.peakVoices < 8) warnings.push(`${c.id} excluded: only ${c.peakVoices} voices sound`);
  const [first, second] = ranking;
  if (second && (first!.nsPerSample - second.nsPerSample) / first!.nsPerSample < CLOSE_SHARE) {
    warnings.push(`${first!.id} and ${second.id} are within ${CLOSE_SHARE * 100} % natively: the native proxy cannot separate them; consider benchmarking both (--patch)`);
  }
  return { chosen: first!, ranking, warnings };
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** Runs llm_bench `repeats` times on one Patch blob and returns the candidate (median cost, peak voices). */
export function measureNative(llmBench: string, id: string, blob: Uint8Array, script: NoteScript, repeats: number): Candidate {
  const dir = mkdtempSync(join(tmpdir(), 'llm-bench-'));
  try {
    const blobPath = join(dir, 'patch.bin');
    const scriptPath = join(dir, 'script.txt');
    writeFileSync(blobPath, blob);
    writeFileSync(scriptPath, formatResolvedScript(script));
    const costs: number[] = [];
    let peak = 0;
    for (let i = 0; i < repeats; i++) {
      const r = spawnSync(llmBench, ['--patch-blob', blobPath, '--script', scriptPath, '--patch-id', id, '--only', 'voices-8'], { encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`llm_bench failed on ${id}: ${r.stdout}${r.stderr}`);
      const run = parseReport(r.stdout).runs['voices-8'];
      if (!run) throw new Error(`llm_bench gave no voices-8 run for ${id}`);
      costs.push(run.cyclesPerSample);
      peak = run.peakVoices;
    }
    return { id, nsPerSample: median(costs), peakVoices: peak };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** How many of the top candidates `bench:prepare` lists for the board (the native order is only a proxy). */
export const DEFAULT_CANDIDATES = 3;

/** The commands that prepare the firmware inputs for the top `n` candidates, in native rank order. */
export function candidateCommands(ranking: Candidate[], n: number): string[] {
  return ranking.slice(0, n).map((c, i) => `pnpm bench:prepare --patch ${c.id}   # native rank ${i + 1}`);
}
