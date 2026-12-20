// Renders one short clip per Factory Patch with the native core and compresses it to AAC (m4a).
//   node site/clips.ts            (needs build/core/llm_render — `pnpm build:native` — and ffmpeg)
// The event script of each clip is derived from the Patch alone, so the clips can be redone bit for bit (seed 0).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative, unwrapPatch } from '../scripts/lib/render.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const factory = join(root, 'content/factory');
const outDir = join(root, 'site/assets/clips');
mkdirSync(outDir, { recursive: true });

interface Pattern { mode: string; root: number }
interface PatchLike { engine: { voice: { mode: string } }; pattern?: Pattern }

/** The event script of a clip: the Pattern runs by itself; otherwise a chord (poly) or a short line (mono, legato). */
export function clipScript(patch: PatchLike): string {
  const mode = patch.pattern?.mode ?? 'off';
  if (mode !== 'off') return ['0 play', 'until 8', '8 stop'].join('\n');
  const r = patch.pattern?.root ?? 48;
  const lines: string[] = [];
  if (patch.engine.voice.mode === 'poly') {
    for (const n of [0, 7, 15]) lines.push(`0 on ${r + n} 96`, `3.5 off ${r + n}`);
    for (const [t, n] of [[4, 12], [5, 10], [6, 7]] as const) lines.push(`${t} on ${r + n} 90`, `${t + 0.9} off ${r + n}`);
    lines.push('until 7.5');
  } else {
    for (const [t, n] of [[0, 0], [1.6, 3], [3.2, 7], [4.8, 5], [6.2, 0]] as const) lines.push(`${t} on ${r + n} 100`, `${t + 1.5} off ${r + n}`);
    lines.push('until 8');
  }
  return lines.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const tmp = mkdtempSync(join(tmpdir(), 'site-clips-'));
  try {
    for (const file of readdirSync(factory).filter((f) => f.endsWith('.json') && f !== 'init.json').sort()) {
      const slug = file.slice(0, -5);
      const patch = unwrapPatch(JSON.parse(readFileSync(join(factory, file), 'utf8'))) as PatchLike;
      const script = join(tmp, `${slug}.txt`);
      const wav = join(tmp, `${slug}.wav`);
      writeFileSync(script, clipScript(patch) + '\n');
      const r = runNative(patch, ['--script', script, '--seed', '0', '--sample-rate', '48000', '--out', wav]);
      if (r.status !== 0 || !r.report?.nonSilent) throw new Error(`${slug}: render failed (${r.stderr.trim() || JSON.stringify(r.report)})`);
      const enc = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-t', '9.5', '-af', 'afade=t=out:st=8:d=1.5', '-c:a', 'aac', '-b:a', '80k', '-movflags', '+faststart', join(outDir, `${slug}.m4a`)], { encoding: 'utf8' });
      if (enc.status !== 0) throw new Error(`${slug}: ffmpeg: ${enc.stderr}`);
      console.log(`ok ${slug}: ${r.report.seconds.toFixed(1)} s, ${r.report.lufs?.toFixed(1)} LUFS`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
