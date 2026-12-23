// A matching run made ready for listening, and the picks brought back into its report. The listener's side is the page
// (eval/test/browser/matching-page.test.ts); here the files are asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { importMatchingScores, prepareMatchingListening } from '../src/matchingListen.ts';
import type { MatchingKey, MatchingManifest, MatchingScores } from '../src/matchingListen.ts';
import { loadMatchingImages } from '../src/matchingImages.ts';
import { runMatching } from '../src/matching.ts';
import type { MatchingMetrics } from '../src/matching.ts';
import { IMAGE_READING, EXPLANATION, patchFor, answer, scriptedProvider } from './support/provider.ts';

async function matchingRun(provider = scriptedProvider()) {
  const root = mkdtempSync(join(tmpdir(), 'llm-match-listen-'));
  const { dir } = await runMatching(
    { provider: 'openai', model: 'fixture-model', runsDir: root },
    { fetchFn: provider.fetchFn, env: { OPENAI_API_KEY: 'sk-test-fixture' }, preparer: { prepare: async () => ({ mediaType: 'image/jpeg', data: 'AAAA', width: 1, height: 1 }), close: async () => {} } },
  );
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(dir, path), 'utf8')) as T;
  return { dir, read, drop: () => rmSync(root, { recursive: true, force: true }) };
}

test('24 sounds, each with its image among 4 choices, shuffled; nothing in the folder says what a sound or an image is', async () => {
  const r = await matchingRun();
  try {
    prepareMatchingListening(r.dir);
    const manifest = r.read<MatchingManifest>('listen/listen.json');
    const key = r.read<MatchingKey>('matching-key.json');
    assert.equal(manifest.kind, 'matching');
    assert.equal(manifest.trials.length, 24);
    assert.equal(manifest.session, key.session);
    const images = loadMatchingImages();
    for (const t of manifest.trials) {
      assert.equal(t.choices.length, 4);
      assert.equal(new Set(t.choices.map((c) => c.image)).size, 4);
      const about = key.trials[t.key]!;
      assert.ok(t.choices.some((c) => key.images[c.image] === about.image), 'the right image is one of the choices');
      assert.equal(key.images[about.correct], about.image);
      assert.ok(t.choices.some((c) => c.image === about.correct));
    }
    // Every image is the right answer for exactly 2 sounds, and the right answer is not always in the same place.
    for (const image of images) assert.equal(Object.values(key.trials).filter((t) => t.image === image.id).length, 2);
    assert.ok(new Set(manifest.trials.map((t) => t.choices.findIndex((c) => c.image === key.trials[t.key]!.correct))).size > 1);

    // The listening folder: only opaque names; the page's data holds no name, Macro name, reading or Explanation.
    const files = readdirSync(join(r.dir, 'listen'));
    assert.equal(files.filter((f) => f.endsWith('.wav')).length, 24);
    assert.equal(files.filter((f) => f.endsWith('.jpg')).length, 12);
    const everything = [files.join(' '), JSON.stringify(manifest)].join('\n');
    for (const image of images) {
      assert.ok(!everything.includes(image.id) && !everything.includes(image.file) && !everything.includes(image.subject));
    }
    assert.doesNotMatch(everything, /_v\d|Soft Glow|Glow|Halo|Sway|Swell/);
    assert.ok(!everything.includes(IMAGE_READING) && !everything.includes(EXPLANATION));
    // The sound is the file of the variation the key names, and the images are the repository's.
    for (const t of manifest.trials) {
      const id = key.trials[t.key]!.variation;
      assert.deepEqual(readFileSync(join(r.dir, 'listen', t.audio)), readFileSync(join(r.dir, `renders/${id}.wav`)));
    }
  } finally {
    r.drop();
  }
});

test('no file of the listening folder says in what order the sounds or the images were made: all have the same time', async () => {
  const r = await matchingRun();
  try {
    prepareMatchingListening(r.dir);
    const times = new Set(readdirSync(join(r.dir, 'listen')).map((f) => statSync(join(r.dir, 'listen', f)).mtimeMs));
    assert.equal(times.size, 1);
    assert.ok([...times][0]! < Date.now() - 86_400_000, 'a fixed time in the past, not the time of the copy');
  } finally {
    r.drop();
  }
});

test('the picks are scored against the key; the report states the score against 12 of 24, and the verdict only once all 24 were heard', async () => {
  const r = await matchingRun();
  try {
    prepareMatchingListening(r.dir);
    const manifest = r.read<MatchingManifest>('listen/listen.json');
    const key = r.read<MatchingKey>('matching-key.json');
    const pick = (right: number): MatchingScores => ({
      scoresFormat: 1,
      kind: 'matching',
      session: manifest.session,
      answers: Object.fromEntries(manifest.trials.map((t, i) => [t.key, i < right ? key.trials[t.key]!.correct : t.choices.find((c) => c.image !== key.trials[t.key]!.correct)!.image])),
    });
    importMatchingScores(r.dir, pick(11));
    let metrics = r.read<MatchingMetrics>('metrics.json');
    assert.deepEqual(metrics.matching.score, { correct: 11, total: 24 });
    assert.equal(metrics.matching.verdict, 'fail');
    assert.match(readFileSync(join(r.dir, 'report.md'), 'utf8'), /Matching score: 11 of 24 .*needs 12 of 24/);
    // The same session can be scored again by importing a corrected file; the page's export, not the key, is the input.
    importMatchingScores(r.dir, pick(12));
    metrics = r.read<MatchingMetrics>('metrics.json');
    assert.equal(metrics.matching.verdict, 'pass');
    assert.ok(existsSync(join(r.dir, 'listening.json')));

    // Not this session, not all answered, an unknown answer: refused or not judged.
    assert.throws(() => importMatchingScores(r.dir, { ...pick(12), session: 'other' }), /another listening session/);
    assert.throws(() => importMatchingScores(r.dir, { ...pick(12), answers: { ...pick(12).answers, [manifest.trials[0]!.key]: 'nope.jpg' } }), /not a choice/);
    assert.throws(() => importMatchingScores(r.dir, { scoresFormat: 1, kind: 'ratings' }), /not a matching scores file/);
    const some = pick(12);
    delete some.answers[manifest.trials[0]!.key];
    importMatchingScores(r.dir, some);
    metrics = r.read<MatchingMetrics>('metrics.json');
    assert.equal(metrics.matching.verdict, 'not judged');
    assert.deepEqual(metrics.matching.score, { correct: 11, total: 23 });
    assert.match(readFileSync(join(r.dir, 'report.md'), 'utf8'), /23 were heard/);
  } finally {
    r.drop();
  }
});

test('with a sound missing the other trials are still made, and preparing again starts a new session', async () => {
  const provider = scriptedProvider((a) => (a.direction === 3 ? { text: 'not json' } : { text: answer(patchFor(a.direction), 'arrays', { imageReading: IMAGE_READING }) }));
  const r = await matchingRun(provider);
  try {
    prepareMatchingListening(r.dir);
    const first = r.read<MatchingManifest>('listen/listen.json');
    assert.equal(first.trials.length, 20);
    prepareMatchingListening(r.dir);
    assert.notEqual(r.read<MatchingManifest>('listen/listen.json').session, first.session);
  } finally {
    r.drop();
  }
});
