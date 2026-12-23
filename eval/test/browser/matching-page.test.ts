// The listening page in matching mode, as the maintainer uses it: opened from disk in a real browser, on a throwaway
// matching run. Its export goes back into the run's report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { runMatching } from '../../src/matching.ts';
import type { MatchingMetrics } from '../../src/matching.ts';
import { importMatchingScores, prepareMatchingListening } from '../../src/matchingListen.ts';
import type { MatchingKey, MatchingManifest, MatchingScores } from '../../src/matchingListen.ts';
import { loadMatchingImages } from '../../src/matchingImages.ts';
import { EXPLANATION, IMAGE_READING, scriptedProvider } from '../support/provider.ts';

const PAGE = new URL('../../listen/index.html', import.meta.url).href;

test('hear each sound, pick its image out of 4, export; the picks are the ones made and go into the report', async () => {
  const root = mkdtempSync(join(tmpdir(), 'llm-match-page-'));
  const browser = await chromium.launch();
  try {
    const { dir } = await runMatching(
      { provider: 'openai', model: 'fixture-model', runsDir: root },
      { fetchFn: scriptedProvider().fetchFn, env: { OPENAI_API_KEY: 'sk-test-fixture' }, preparer: { prepare: async () => ({ mediaType: 'image/jpeg', data: 'AAAA', width: 1, height: 1 }), close: async () => {} } },
    );
    prepareMatchingListening(dir);
    const read = <T>(path: string): T => JSON.parse(readFileSync(join(dir, path), 'utf8')) as T;
    const manifest = read<MatchingManifest>('listen/listen.json');
    const key = read<MatchingKey>('matching-key.json');
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => void (m.type() === 'error' && problems.push(m.text())));
    await page.goto(PAGE);
    await page.getByLabel('Listening folder').setInputFiles(join(dir, 'listen'));

    const trial = page.locator('section.trial');
    assert.equal(await trial.count(), 24);
    assert.equal(await page.locator('audio').count(), 24);
    assert.equal(await page.locator('section.trial img').count(), 96);
    assert.equal(await page.locator('section.generation').count(), 0, 'no rating questions in matching mode');
    const exportButton = page.getByRole('button', { name: 'Export scores' });
    assert.ok(await exportButton.isDisabled(), 'nothing is picked yet');

    // Every sound plays and every image loads.
    await page.waitForFunction(() => [...document.querySelectorAll('audio')].every((a) => a.readyState > 0 && a.duration > 0));
    await page.waitForFunction(() => [...document.querySelectorAll('img')].every((i) => i.complete && i.naturalWidth > 0));
    // Nothing the page shows or holds says what a sound or an image is.
    const html = await page.content();
    for (const image of loadMatchingImages()) assert.ok(!html.includes(image.id) && !html.includes(image.subject) && !html.includes(image.file));
    assert.doesNotMatch(html, /\.wav|_v\d|Soft Glow|Glow|Halo|Sway|Swell/);
    assert.ok(!html.includes(IMAGE_READING) && !html.includes(EXPLANATION));

    // Pick the right image for the first 13 sounds, a wrong one for the rest; the right one is not always in the same place.
    const expected: Record<string, string> = {};
    for (const [n, t] of manifest.trials.entries()) {
      const about = key.trials[t.key]!;
      const choice = t.choices.findIndex((c) => (n < 13 ? c.image === about.correct : c.image !== about.correct));
      expected[t.key] = t.choices[choice]!.image;
      await trial.nth(n).getByRole('radio', { name: `Image ${'ABCD'[choice]}` }).check();
      if (n === 0) assert.equal(await page.locator('#progress').textContent(), 'Picked 1 of 24 sounds');
    }
    assert.ok(await exportButton.isEnabled());
    assert.equal(await page.locator('#progress').textContent(), 'Picked 24 of 24 sounds');

    // A reload keeps what was picked.
    await page.reload();
    await page.getByLabel('Listening folder').setInputFiles(join(dir, 'listen'));
    assert.equal(await page.locator('#progress').textContent(), 'Picked 24 of 24 sounds');
    const [download] = await Promise.all([page.waitForEvent('download'), exportButton.click()]);
    const scores = JSON.parse(readFileSync((await download.path())!, 'utf8')) as MatchingScores;
    assert.equal(scores.session, manifest.session);
    assert.equal(scores.kind, 'matching');
    assert.deepEqual(scores.answers, expected);
    importMatchingScores(dir, scores);
    assert.deepEqual(read<MatchingMetrics>('metrics.json').matching.score, { correct: 13, total: 24 });
    assert.match(readFileSync(join(dir, 'report.md'), 'utf8'), /Matching score: 13 of 24/);
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    rmSync(root, { recursive: true, force: true });
  }
});
