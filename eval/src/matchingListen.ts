// The matching run made ready for blind matching by ear, and the listener's picks brought back into its report.
// For each sound that was made, the listener hears it and picks its image out of 4: the right one and three of the
// other images, in a random order. The page is shown no name, Macro name, Image reading or Explanation.
import { randomBytes, randomInt } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson, writeJson } from './files.ts';
import { loadMatchingImages } from './matchingImages.ts';
import type { MatchingImage } from './matchingImages.ts';
import { renderMatchingReport, summarizeMatching } from './matching.ts';
import type { MatchingResults, MatchingRun } from './matching.ts';

/** `listen/listen.json`: what the page reads besides the audio and the images. */
export interface MatchingManifest {
  readonly session: string;
  readonly kind: 'matching';
  readonly trials: readonly {
    readonly key: string;
    readonly audio: string;
    /** 4 opaque image file names, shuffled. */
    readonly choices: readonly { readonly image: string }[];
  }[];
}

/** `matching-key.json`, which the page never reads. */
export interface MatchingKey {
  readonly session: string;
  /** Opaque image file name -> the image's id. */
  readonly images: Readonly<Record<string, string>>;
  readonly trials: Readonly<Record<string, { readonly image: string; readonly variation: string; /** The file name of the right choice. */ readonly correct: string }>>;
}

/** The file the page exports. */
export interface MatchingScores {
  readonly scoresFormat: 1;
  readonly kind: 'matching';
  readonly session: string;
  /** Trial key -> the file name of the image picked. */
  answers: Record<string, string>;
}

const opaque = () => randomBytes(8).toString('hex');

/** Every file of the listening folder gets this time, so that the order in which they were made cannot be read from it. */
const SAME_TIME = new Date('2000-01-01T00:00:00Z');

function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export function prepareMatchingListening(dir: string, images: readonly MatchingImage[] = loadMatchingImages()): { trials: number } {
  if (existsSync(join(dir, 'listening.json'))) throw new Error('this run already has scores in listening.json; delete it to start a new session');
  const results = readJson<MatchingResults>(join(dir, 'results.json'));
  if (images.length < 4) throw new Error('the matching test needs at least 4 images');
  rmSync(join(dir, 'listen'), { recursive: true, force: true });
  mkdirSync(join(dir, 'listen'), { recursive: true });

  // One opaque file for each image, the same in every trial.
  const files = new Map(images.map((image) => [image.id, `${opaque()}.jpg`]));
  // Copied in a random order, and given the same time afterwards: neither the order of creation nor the times say which image is which.
  for (const image of shuffled(images)) copyFileSync(image.path, join(dir, 'listen', files.get(image.id)!));

  const keyTrials: Record<string, MatchingKey['trials'][string]> = {};
  const trials = shuffled(
    results.images.flatMap((image) =>
      image.variations.flatMap((v) => {
        if (v.outcome !== 'ok') return [];
        const audio = `${opaque()}.wav`;
        const correct = files.get(image.id)!;
        const others = shuffled(images.filter((i) => i.id !== image.id)).slice(0, 3).map((i) => files.get(i.id)!);
        const key = opaque();
        keyTrials[key] = { image: image.id, variation: v.id, correct };
        return [{ key, audio, choices: shuffled([correct, ...others]).map((file) => ({ image: file })) }];
      }),
    ),
  );
  // The sounds too are copied in the shuffled order of the trials, not the order they were made in.
  for (const t of trials) copyFileSync(join(dir, 'renders', `${keyTrials[t.key]!.variation}.wav`), join(dir, 'listen', t.audio));
  const session = opaque();
  writeJson(join(dir, 'matching-key.json'), { session, images: Object.fromEntries([...files].map(([id, file]) => [file, id])), trials: keyTrials } satisfies MatchingKey);
  writeJson(join(dir, 'listen', 'listen.json'), { session, kind: 'matching', trials } satisfies MatchingManifest);
  for (const file of readdirSync(join(dir, 'listen'))) utimesSync(join(dir, 'listen', file), SAME_TIME, SAME_TIME);
  return { trials: trials.length };
}

/** Checks the page's export, keeps it as `listening.json` and writes the run's metrics and report again with the score. */
export function importMatchingScores(dir: string, value: unknown): void {
  const key = readJson<MatchingKey>(join(dir, 'matching-key.json'));
  const scores = value as MatchingScores;
  if (scores?.scoresFormat !== 1 || scores.kind !== 'matching' || !scores.answers) throw new Error('this is not a matching scores file of the listening page');
  if (scores.session !== key.session) throw new Error('these scores are from another listening session of this run');
  const manifest = readJson<MatchingManifest>(join(dir, 'listen', 'listen.json'));
  let correct = 0;
  let total = 0;
  for (const [trial, picked] of Object.entries(scores.answers)) {
    const about = key.trials[trial];
    if (!about) throw new Error(`the scores answer a sound this session does not have: ${trial}`);
    if (!manifest.trials.find((t) => t.key === trial)!.choices.some((c) => c.image === picked)) throw new Error(`the answer for ${trial} is not a choice of that sound`);
    total++;
    if (picked === about.correct) correct++;
  }
  const run = readJson<MatchingRun>(join(dir, 'run.json'));
  const metrics = summarizeMatching(run, readJson<MatchingResults>(join(dir, 'results.json')), { correct, total });
  writeJson(join(dir, 'listening.json'), scores);
  writeJson(join(dir, 'metrics.json'), metrics);
  writeFileSync(join(dir, 'report.md'), renderMatchingReport(run, metrics));
}
