// The listening page as the maintainer uses it: opened from disk in a real browser, on a throwaway run. Its export
// goes back into the run's report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { importScores, prepareListening } from '../../src/listen.ts';
import type { ListenKey, ListenManifest, Scores } from '../../src/listening.ts';
import { factory, fixtureRun } from '../support/listening.ts';

const PAGE = new URL('../../listen/index.html', import.meta.url).href;

test('rate blind, lock, judge distinctness, export; the scores are those chosen and go into the report', async () => {
  const run = await fixtureRun();
  const browser = await chromium.launch();
  try {
    await prepareListening(run.dir, factory(24));
    const manifest = run.read<ListenManifest>('listen/listen.json');
    const key = run.read<ListenKey>('listen-key.json');
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => void (m.type() === 'error' && problems.push(m.text())));
    await page.goto(PAGE);
    await page.getByLabel('Listening folder').setInputFiles(join(run.dir, 'listen'));

    const lock = page.getByRole('button', { name: 'Lock ratings' });
    const generation = page.locator('section.generation');
    assert.equal(await generation.count(), manifest.generations.length);
    assert.ok(await lock.isDisabled(), 'nothing is rated yet');
    for (const [n, g] of manifest.generations.entries()) {
      const section = generation.nth(n);
      assert.equal(await section.locator('h2').textContent(), g.text);
      assert.equal(await section.locator('.item').count(), g.items.length);
      assert.equal(await section.getByText('Starting sound').count(), g.reference === undefined ? 0 : 1);
      for (let i = 0; i < g.items.length; i++) {
        const item = section.locator('.item').nth(i);
        await item.getByRole('radio', { name: 'Fit 4' }).check();
        await item.getByRole('radio', { name: i === 0 ? 'Not usable' : 'Usable', exact: true }).check();
      }
    }
    // Every sound plays, and no file name is in the page: an item's origin cannot be read off it.
    await page.waitForFunction(() => [...document.querySelectorAll('audio')].every((a) => a.readyState > 0 && a.duration > 0));
    assert.doesNotMatch(await page.content(), /\.wav|_v\d|baseline|factory/i);
    assert.equal(await page.locator('section.distinct').count(), 0, 'not asked before the ratings are locked');

    assert.equal(await page.getByLabel('Round 2 file').isVisible(), false, 'not asked for before the ratings are locked');
    // A reload keeps what was chosen.
    await page.reload();
    await page.getByLabel('Listening folder').setInputFiles(join(run.dir, 'listen'));
    await lock.click();
    // Round 2 needs the file that says which sounds are Variations, asked for only now.
    assert.equal(await page.locator('section.distinct').count(), 0);
    await page.getByLabel('Round 2 file').setInputFiles(join(run.dir, 'listen-round2.json'));
    assert.ok(await generation.first().locator('.item input').first().isDisabled());
    const questions = page.locator('section.distinct');
    await questions.first().waitFor();
    assert.equal(await questions.count(), manifest.generations.length);
    for (let n = 0; n < manifest.generations.length; n++) {
      assert.equal(await questions.nth(n).locator('audio').count(), 4);
      await questions.nth(n).getByRole('radio', { name: n === 0 ? 'No, too alike' : 'Yes, distinct' }).check();
    }

    // The round 2 file is remembered too.
    await page.reload();
    await page.getByLabel('Listening folder').setInputFiles(join(run.dir, 'listen'));
    await questions.first().waitFor();
    assert.equal(await questions.count(), manifest.generations.length);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export scores' }).click()]);
    const file = await download.path();
    const scores = JSON.parse(readFileSync(file, 'utf8')) as Scores;
    assert.equal(scores.session, manifest.session);
    for (const g of manifest.generations) {
      for (const [i, item] of g.items.entries()) assert.deepEqual(scores.ratings[item.key], { fit: 4, usable: i !== 0 });
    }
    assert.deepEqual(scores.distinct, Object.fromEntries(manifest.generations.map((g, n) => [g.id, n !== 0])));
    assert.equal(Object.keys(scores.ratings).length, Object.keys(key.items).length);
    importScores(run.dir, scores);
    assert.match(run.text('report.md'), /Clearly distinct: 66\.7 % \(2\/3\)/);
    assert.deepEqual(problems, []);
  } finally {
    await browser.close();
    run.drop();
  }
});
