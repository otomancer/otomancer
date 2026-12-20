// "Made with its own presets": a short piece built only from Factory Patches, rendered with the native core.
//   node site/song.ts      (needs build/core/llm_render — `pnpm build:native` — and ffmpeg)
// Each part is one Factory Patch rendered alone from its own event script (site/song/<slug>.txt, seed 0, 48 kHz), so
// every stem is reproducible bit for bit. ffmpeg then adds the stems with the gains and entry fades below and encodes
// the result. Key C major / A minor, 116 BPM (the tempo of Hollow Log Drummers' own Pattern), 48 bars of 4/4 = about 100 s.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNative, unwrapPatch } from '../scripts/lib/render.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const BPM = 116;
const BEAT = 60 / BPM;
const BAR = 4 * BEAT;
const bar = (n: number) => (n - 1) * BAR; // start of bar n (1-based), in seconds
const FINAL = bar(49); // end of the 48 bars

interface Note { at: number; beats: number; note: number; vel?: number } // `at` in seconds
const events = (notes: Note[], extra: [number, string][] = [], overlap = 0): string[] =>
  [...notes.flatMap((n) => [[n.at, `on ${n.note} ${n.vel ?? 96}`], [n.at + n.beats * BEAT + overlap, `off ${n.note}`]] as [number, string][]), ...extra]
    .sort((a, b) => a[0] - b[0])
    .map(([t, e]) => `${t.toFixed(4)} ${e}`);

// Chords, two bars each: Am F C G, six times over the 48 bars.
const chords = [[57, 60, 64], [53, 57, 60], [55, 60, 64], [55, 59, 62]];
const bassRoots = [33, 29, 36, 31];
const chordAt = (i: number) => chords[i % 4];

const pad: Note[] = [];
for (let i = 1; i < 23; i++) for (const note of chordAt(i)) pad.push({ at: bar(2 * i + 1), beats: 8 - 0.25, note, vel: 80 }); // bars 3 to 46
for (const note of chordAt(0)) pad.push({ at: bar(47), beats: 8, note, vel: 80 }); // the last chord is Am again and rings out

// Midnight Chandelier: eighth-note arpeggio of each chord, an octave up, from bar 3.
const chandelier: Note[] = [];
for (let i = 1; i < 24; i++) {
  const c = chordAt(i).map((n) => n + 12);
  const order = [0, 1, 2, 1, 0, 1, 2, 1];
  for (let bar2 = 0; bar2 < 2; bar2++) order.forEach((k, j) => chandelier.push({ at: bar(2 * i + 1 + bar2) + j * 0.5 * BEAT, beats: 1.5, note: c[k], vel: j % 4 === 0 ? 84 : 66 }));
}

// Lone Valley Whistle: one phrase per chord from bar 17 to 32, [beats, note] pairs in sequence (note 0 = rest).
const phrases: [number, number][][] = [
  [[3, 69], [1, 72], [2, 76], [2, 74]], // Am
  [[2, 72], [2, 69], [3, 77], [1, 76]], // F
  [[2, 79], [2, 76], [2, 72], [2, 74]], // C
  [[3, 71], [1, 74], [3, 79], [1, 76]], // G
  [[2, 76], [3, 81], [1, 79], [2, 76]], // Am, higher
  [[2, 77], [2, 72], [2, 69], [2, 72]], // F
  [[2, 79], [1, 76], [1, 79], [4, 84]], // C
  [[3, 74], [1, 71], [4, 67]], // G, settles
];
const whistle: Note[] = [];
phrases.forEach((phrase, i) => {
  let at = bar(17 + 2 * i);
  for (const [beats, note] of phrase) {
    if (note) whistle.push({ at, beats, note, vel: 92 });
    at += beats * BEAT;
  }
});

// Rubber Bass: bars 9 to 40, the root of each chord in a fixed groove; Foundation Rumble holds the same roots two octaves down.
const bass: Note[] = [];
const sub: Note[] = [];
for (let b = 9; b <= 40; b++) {
  const r = bassRoots[Math.floor((b - 1) / 2) % 4];
  for (const [beat, beats, note] of [[0, 1, r], [1.5, 0.5, r], [2, 1, r], [3.5, 0.5, r + 12]] as const) bass.push({ at: bar(b) + beat * BEAT, beats, note, vel: 100 });
  if (b % 2 === 1) sub.push({ at: bar(b), beats: 8 - 0.25, note: r, vel: 90 });
}

// Pressure Break: one long note as a riser into bar 17 and again into bar 41.
const riser: Note[] = [{ at: bar(15), beats: 8, note: 48, vel: 100 }, { at: bar(39), beats: 8, note: 48, vel: 100 }];

interface Stem { slug: string; script: string[]; gain: number; fadeIn: number; fadeOut: number; note: string }
const stems: Stem[] = [
  { slug: 'breathing-vault', script: ['0 play', `${FINAL} stop`, `until ${FINAL}`], gain: 0.5, fadeIn: 8, fadeOut: 6, note: 'drone under everything, its own Pattern' },
  { slug: 'glacier-pad', script: [...events(pad), `until ${FINAL}`], gain: 0.6, fadeIn: 0, fadeOut: 3, note: 'chords Am F C G from bar 3' },
  { slug: 'midnight-chandelier', script: [...events(chandelier), `until ${FINAL}`], gain: 0.9, fadeIn: 0, fadeOut: 4, note: 'eighth-note arpeggio of the chords, from bar 3' },
  { slug: 'hollow-log-drummers', script: [`${bar(5)} play`, `${bar(41)} stop`, `until ${bar(41)}`], gain: 0.38, fadeIn: 0, fadeOut: 0, note: 'percussion: its own sequence Pattern (116 BPM), bars 5 to 40' },
  { slug: 'rubber-bass', script: [...events(bass), `until ${bar(41)}`], gain: 1.2, fadeIn: 0, fadeOut: 0, note: 'bass groove on the roots of the chords, bars 9 to 40' },
  { slug: 'foundation-rumble', script: [...events(sub), `until ${bar(41)}`], gain: 0.45, fadeIn: 0, fadeOut: 0, note: 'sub bass holding the roots, bars 9 to 40' },
  { slug: 'pressure-break', script: [...events(riser), `until ${FINAL}`], gain: 0.4, fadeIn: 0, fadeOut: 0, note: 'risers into bars 17 and 41' },
  { slug: 'lone-valley-whistle', script: [...events(whistle, [], 0.04), `until ${bar(33)}`], gain: 1.2, fadeIn: 0, fadeOut: 0, note: 'melody, bars 17 to 32' },
];

const songDir = join(root, 'site/song');
const tmp = mkdtempSync(join(tmpdir(), 'site-song-'));
try {
  const inputs: string[] = [];
  const filters: string[] = [];
  stems.forEach((s, i) => {
    writeFileSync(join(songDir, `${s.slug}.txt`), `# ${s.slug}: ${s.note}\n` + s.script.join('\n') + '\n');
    const wav = join(tmp, `${s.slug}.wav`);
    const patch = unwrapPatch(JSON.parse(readFileSync(join(root, 'content/factory', `${s.slug}.json`), 'utf8')));
    const r = runNative(patch, ['--script', join(songDir, `${s.slug}.txt`), '--seed', '0', '--sample-rate', '48000', '--out', wav]);
    if (r.status !== 0 || !r.report?.nonSilent) throw new Error(`${s.slug}: ${r.stderr.trim() || JSON.stringify(r.report)}`);
    console.log(`stem ${s.slug}: ${r.report.seconds.toFixed(1)} s, ${r.report.lufs?.toFixed(1)} LUFS`);
    inputs.push('-i', wav);
    const fx = [`volume=${s.gain}`, ...(s.fadeIn ? [`afade=t=in:d=${s.fadeIn}`] : []), ...(s.fadeOut ? [`afade=t=out:st=${FINAL - s.fadeOut}:d=${s.fadeOut}`] : [])];
    filters.push(`[${i}:a]${fx.join(',')}[a${i}]`);
  });
  const mix = `${filters.join(';')};${stems.map((_, i) => `[a${i}]`).join('')}amix=inputs=${stems.length}:normalize=0,atrim=0:${FINAL + 4},afade=t=out:st=${FINAL - 1}:d=5,loudnorm=I=-17:TP=-2:LRA=11[out]`;
  const enc = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...inputs, '-filter_complex', mix, '-map', '[out]', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', join(root, 'site/assets/song/song.m4a')], { encoding: 'utf8' });
  if (enc.status !== 0) throw new Error(`ffmpeg: ${enc.stderr}`);
  writeFileSync(join(songDir, 'README.md'), `# The song\n\nMade with Otomancer's own Factory Patches, no sample and no outside material. Key C major / A minor, 116 BPM, 48 bars.\n\n${stems.map((s) => `- \`${s.slug}\`: ${s.note} (gain ${s.gain}${s.fadeIn ? `, fade in ${s.fadeIn} s` : ''}${s.fadeOut ? `, fade out ${s.fadeOut} s` : ''})`).join('\n')}\n\nRebuild: \`pnpm build:native && pnpm site:song\`. Each stem is rendered with seed 0 at 48 kHz from \`<slug>.txt\` and is reproducible bit for bit; the mix and the AAC encode are ffmpeg's.\n`);
  console.log('song written to site/assets/song/song.m4a');
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
