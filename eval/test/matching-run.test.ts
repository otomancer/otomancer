// The matching run end to end: the 12 images through the production fan-out with a scripted provider at the network
// seam, the native render tool below. The image preparer is a stand-in (the real one has its own browser test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGE_CONTRACT_VERSION } from '../../web/src/llm/compose.ts';
import type { GenerationRecord } from '../../web/src/llm/record.ts';
import { runMatching } from '../src/matching.ts';
import type { MatchingDeps, MatchingOptions } from '../src/matching.ts';
import type { ImagePreparer } from '../src/prepareImage.ts';
import { IMAGE_READING, patchFor, answer, scriptedProvider } from './support/provider.ts';

const KEY = 'sk-test-SENTINEL-0123456789';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]).toString('base64');
const preparer = (seen: string[] = []): ImagePreparer => ({
  prepare: async (path) => {
    seen.push(path);
    return { mediaType: 'image/jpeg', data: JPEG, width: 768, height: 512 };
  },
  close: async () => {},
});

async function run(options: Partial<MatchingOptions> = {}, provider = scriptedProvider(), deps: Partial<MatchingDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'llm-match-'));
  const prepared: string[] = [];
  const outcome = await runMatching(
    { provider: 'openai', model: 'fixture-model', runsDir: root, ...options },
    { fetchFn: provider.fetchFn, env: { OPENAI_API_KEY: KEY }, now: () => new Date('2026-12-23T10:00:00Z'), preparer: preparer(prepared), ...deps },
  );
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(outcome.dir, path), 'utf8')) as T;
  return { ...outcome, root, calls: provider.calls, prepared, read, text: (p: string) => readFileSync(join(outcome.dir, p), 'utf8'), drop: () => rmSync(root, { recursive: true, force: true }) };
}

test('12 images, 2 Variations each, from the image alone: 24 image requests with no Prompt, the faithful one and one other', async () => {
  const r = await run();
  try {
    assert.equal(r.dir, join(r.root, '2026-12-23_fixture-model_matching'));
    assert.equal(r.calls.length, 24);
    assert.equal(r.prepared.length, 12);
    for (const call of r.calls) {
      assert.equal(call.image, `data:image/jpeg;base64,${JPEG}`);
      assert.doesNotMatch(call.user, /^Prompt:/m, 'no Prompt');
      assert.match(call.user, /There is no Prompt/);
    }
    // Each image gets Variation 1 and one other; the others are spread evenly over the three other Directions.
    const directions = r.calls.map((c) => c.direction);
    assert.deepEqual(directions.filter((_, i) => i % 2 === 0), Array(12).fill(0));
    const others = directions.filter((_, i) => i % 2 === 1);
    for (const d of [1, 2, 3]) assert.equal(others.filter((x) => x === d).length, 4);

    const records = r.read<GenerationRecord[]>('records.json');
    assert.equal(records.length, 12);
    assert.equal(records[0]!.text, '');
    assert.equal(records[0]!.imageContractVersion, IMAGE_CONTRACT_VERSION);
    assert.equal(records[0]!.variations.length, 2);
    const { images } = r.read<{ images: { id: string; variations: { id: string; imageReading: string }[] }[] }>('results.json');
    assert.equal(images.length, 12);
    for (const image of images) {
      for (const v of image.variations) {
        assert.equal(v.imageReading, IMAGE_READING);
        assert.equal(readFileSync(join(r.dir, `renders/${v.id}.wav`)).toString('latin1', 0, 4), 'RIFF');
        assert.equal(JSON.parse(r.text(`patches/${v.id}.json`)).provenance.imageReading, IMAGE_READING);
      }
    }
    assert.equal(readdirSync(join(r.dir, 'renders')).length, 24);
    assert.ok(!existsSync(join(r.dir, 'listening.json')));
  } finally {
    r.drop();
  }
});

test('the report gives the success rate after retry against 90 %, and no matching score or verdict before anyone listened', async () => {
  const r = await run();
  try {
    const run = r.read<{ matching: { success: { ok: number; total: number; share: number }; score: unknown } }>('metrics.json');
    assert.deepEqual(run.matching.success, { ok: 24, total: 24, share: 1 });
    const report = r.text('report.md');
    assert.match(report, /24 of 24 \(100\.0 %\)/);
    assert.match(report, /≥ 90 %/);
    assert.match(report, /Matching score: pending/);
    assert.match(report, /Verdict: pending/);
    assert.doesNotMatch(report, new RegExp(KEY));
  } finally {
    r.drop();
  }
});

test('a key the model repeats in its Image reading reaches no file of the run', async () => {
  const provider = scriptedProvider((a) => ({ text: answer(patchFor(a.direction), 'arrays', { imageReading: `a wave, key ${KEY}`, explanation: `an explanation with ${KEY}` }) }));
  const r = await run({}, provider);
  try {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
    const text = files(r.dir).filter((f) => !f.endsWith('.wav'));
    assert.ok(text.length > 24);
    for (const file of text) assert.ok(!readFileSync(file, 'utf8').includes(KEY), `${file} holds the key`);
    assert.match(r.text('patches/sea-wave_v1.json'), /a wave, key \[redacted\]/);
  } finally {
    r.drop();
  }
});

test('failed Variations are counted after their retry, with their class, and below 90 % the run fails its generation bar', async () => {
  // Every Direction 4 call fails with an answer that is not JSON, retry included: 4 images lose one sound.
  const provider = scriptedProvider((a) => (a.direction === 3 ? { text: 'not json' } : { text: answer(patchFor(a.direction), 'arrays', { imageReading: IMAGE_READING }) }));
  const r = await run({}, provider, { sleep: async () => {} });
  try {
    const m = r.read<{ matching: { success: { ok: number; total: number }; successVerdict: string; failures: Record<string, number> } }>('metrics.json').matching;
    assert.deepEqual(m.success, { ok: 20, total: 24, share: 20 / 24 });
    assert.equal(m.successVerdict, 'fail');
    assert.deepEqual(m.failures, { invalid_json: 4 });
    assert.match(r.text('report.md'), /20 of 24 \(83\.3 %\), needs ≥ 90 %: fail/);
    assert.equal(readdirSync(join(r.dir, 'renders')).length, 20);
  } finally {
    r.drop();
  }
});

test('a rejected key stops the run and leaves nothing behind', async () => {
  const provider = scriptedProvider(() => ({ status: 401, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) }));
  const root = mkdtempSync(join(tmpdir(), 'llm-match-'));
  try {
    await assert.rejects(
      runMatching({ provider: 'openai', model: 'm', runsDir: root }, { fetchFn: provider.fetchFn, env: { OPENAI_API_KEY: KEY }, preparer: preparer() }),
      (e: Error) => /rejected the key/.test(e.message) && !e.message.includes(KEY),
    );
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('--only is a partial run, judged against no bar', async () => {
  const r = await run({ only: ['sea-wave', 'aurora'] });
  try {
    assert.equal(r.calls.length, 4);
    assert.match(r.text('report.md'), /partial/i);
    assert.equal(r.read<{ matching: { verdict: string } }>('metrics.json').matching.verdict, 'not judged');
  } finally {
    r.drop();
  }
});
