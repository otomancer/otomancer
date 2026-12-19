// Seam: preparing a run directory for listening, then putting the exported scores into its report. The run directory
// is what is asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importScores, prepareListening } from '../src/listen.ts';
import type { ListenKey, ListenManifest, Round2, Scores } from '../src/listening.ts';
import { factory, fixtureRun } from './support/listening.ts';

const wav = (path: string) => readFileSync(path);

test('the listening folder mixes Variations and baselines under opaque names, without the stress Prompts', async () => {
  const run = await fixtureRun();
  try {
    await prepareListening(run.dir, factory(24));
    const manifest = run.read<ListenManifest>('listen/listen.json');
    assert.deepEqual(manifest.generations.map((g) => g.id).sort(), ['pad-concrete-1', 'pad-concrete-2', 'refine-darker']);
    const key = run.read<ListenKey>('listen-key.json');
    assert.equal(key.session, manifest.session);

    for (const g of manifest.generations) {
      const origins = g.items.map((i) => key.items[i.key]!.origin).sort();
      assert.deepEqual(origins, [g.id === 'refine-darker' ? 'keyword' : 'nearest-neighbour', 'model', 'model', 'model', 'model'].sort());
      for (const item of g.items) {
        const { id } = key.items[item.key]!;
        assert.ok(wav(join(run.dir, 'listen', item.audio)).equals(wav(join(run.dir, 'renders', `${id}.wav`))), id);
      }
      // The distinctness round, in a file of its own, names the Variations' sounds and no new copies.
      const variations = g.items.filter((i) => key.items[i.key]!.origin === 'model').map((i) => i.audio);
      assert.deepEqual([...run.read<Round2>('listen-round2.json').distinct[g.id]!].sort(), variations.sort());
      assert.equal(g.reference === undefined, g.id !== 'refine-darker', 'only a Refinement has a starting sound');
    }
    // A sound with a twin in the folder would give away the one without: every file is used once, and no two are alike.
    const files = readdirSync(join(run.dir, 'listen')).filter((f) => f.endsWith('.wav'));
    const used = manifest.generations.flatMap((g) => [...g.items.map((i) => i.audio), ...(g.reference ? [g.reference] : [])]);
    assert.deepEqual(files.sort(), used.sort());
    assert.doesNotMatch(run.text('listen/listen.json'), /distinct/);
    // Nothing the page reads says where a sound came from.
    const shown = run.text('listen/listen.json') + readdirSync(join(run.dir, 'listen')).join(' ');
    assert.doesNotMatch(shown, /_v\d|baseline|model|nearest|keyword|factory|fixture/i);
  } finally {
    run.drop();
  }
});

test('baselines are written beside the run, rendered with the same signal and checks as the Variations', async () => {
  const run = await fixtureRun();
  try {
    await prepareListening(run.dir, factory(24));
    const baselines = run.read<any>('baselines.json');
    assert.equal(baselines.embedding, 'fake-embedding');
    assert.equal(baselines.candidates, 24);
    assert.equal(baselines.prompts['pad-concrete-1'].factory, 'factory:p1');
    assert.deepEqual(baselines.prompts['refine-darker'].rules, ['darker']);
    assert.equal(typeof baselines.prompts['pad-concrete-1'].render.lufs, 'number');
    assert.equal(baselines.prompts['stress-vague'], undefined);
    assert.equal(run.read<any>('baselines/refine-darker.json').patch.engine.filter.cutoff, 1400);
    assert.equal(wav(join(run.dir, 'renders/pad-concrete-1_baseline.wav')).toString('latin1', 0, 4), 'RIFF');
  } finally {
    run.drop();
  }
});

/** Every item scored: the model fit and baseline fit given, usable for all but the first model item. */
function scored(run: { read: <T>(p: string) => T }, fit: { model: number; baseline: number }): Scores {
  const manifest = run.read<ListenManifest>('listen/listen.json');
  const key = run.read<ListenKey>('listen-key.json');
  let unusable = 1;
  const ratings = Object.fromEntries(
    manifest.generations.flatMap((g) => g.items).map((i) => {
      const model = key.items[i.key]!.origin === 'model';
      return [i.key, { fit: model ? fit.model : fit.baseline, usable: !model || unusable-- <= 0 }];
    }),
  );
  const distinct = Object.fromEntries(manifest.generations.map((g) => [g.id, g.id !== 'pad-concrete-2']));
  return { scoresFormat: 1, session: manifest.session, ratings, distinct };
}

test('scores put mean fit against the baseline, usable and distinct into the report', async () => {
  const run = await fixtureRun();
  try {
    await prepareListening(run.dir, factory(24));
    importScores(run.dir, scored(run, { model: 4, baseline: 3 }));
    const { listening } = run.read<any>('metrics.json');
    assert.deepEqual(listening.fit, { model: 4, baseline: 3, generations: 2 });
    assert.deepEqual(listening.refinementFit, { model: 4, baseline: 3, generations: 1 });
    assert.deepEqual([listening.usable.ok, listening.usable.total], [11, 12]);
    assert.deepEqual([listening.distinct.ok, listening.distinct.total], [2, 3]);
    const report = run.text('report.md');
    assert.match(report, /mean fit \| ≥ nearest-neighbour baseline \+ 0\.5 \| 4\.00 against 3\.00/);
    assert.match(report, /usable \| ≥ 60 % \| 91\.7 % \(11\/12\)/);
    assert.match(report, /clearly distinct.*66\.7 % \(2\/3\)/i);
    assert.doesNotMatch(report, /needs blind listening \(ticket 28\)/);
    assert.ok(existsSync(join(run.dir, 'listening.json')));
  } finally {
    run.drop();
  }
});

test('with fewer factory Prompts than the set has, the report says so and gives no baseline verdict', async () => {
  for (const count of [0, 3]) {
    const run = await fixtureRun();
    try {
      await prepareListening(run.dir, factory(count));
      const manifest = run.read<ListenManifest>('listen/listen.json');
      const items = manifest.generations.find((g) => g.id === 'pad-concrete-1')!.items.length;
      assert.equal(items, count === 0 ? 4 : 5);
      importScores(run.dir, scored(run, { model: 5, baseline: 1 }));
      assert.match(run.text('report.md'), new RegExp(`no baseline verdict: ${count} factory Patch(es)? with a curated Prompt, 24 needed`));
      const fit = run.read<any>('metrics.json').bars.default.criteria.find((c: { name: string }) => c.name === 'mean fit');
      assert.notEqual(fit.status, 'pass');
    } finally {
      run.drop();
    }
  }
});

test('scores from another session, out of range or for unknown items are refused and nothing is written', async () => {
  const run = await fixtureRun();
  try {
    await prepareListening(run.dir, factory(24));
    const good = scored(run, { model: 4, baseline: 3 });
    const [first] = Object.keys(good.ratings);
    for (const bad of [
      { ...good, session: 'other' },
      { ...good, ratings: { ...good.ratings, [first!]: { fit: 6, usable: true } } },
      { ...good, ratings: { nope: { fit: 3, usable: true } } },
      { ...good, distinct: { 'stress-vague': true } },
    ]) assert.throws(() => importScores(run.dir, bad));
    assert.ok(!existsSync(join(run.dir, 'listening.json')));
    // Preparing again would orphan imported scores.
    importScores(run.dir, good);
    await assert.rejects(prepareListening(run.dir, factory(24)), /listening\.json/);
  } finally {
    run.drop();
  }
});

test('a Generation left with fewer than two Variations counts as not clearly distinct', async () => {
  const run = await fixtureRun();
  try {
    const results = run.read<{ prompts: { id: string; variations: { outcome: string }[] }[] }>('results.json');
    const fail = (id: string, from: number) => {
      for (const v of results.prompts.find((p) => p.id === id)!.variations.slice(from)) v.outcome = 'failed';
    };
    fail('pad-concrete-1', 1);
    fail('pad-concrete-2', 0);
    writeFileSync(join(run.dir, 'results.json'), JSON.stringify(results));
    await prepareListening(run.dir, factory(24));
    const manifest = run.read<ListenManifest>('listen/listen.json');
    assert.deepEqual(manifest.generations.map((g) => g.id).sort(), ['pad-concrete-1', 'refine-darker'], 'with nothing to hear there is nothing to rate');
    assert.deepEqual(Object.keys(run.read<Round2>('listen-round2.json').distinct), ['refine-darker']);
    importScores(run.dir, { scoresFormat: 1, session: manifest.session, ratings: {}, distinct: { 'refine-darker': true } });
    const { listening } = run.read<any>('metrics.json');
    assert.deepEqual([listening.distinct.ok, listening.distinct.total], [1, 3]);
    assert.match(run.text('report.md'), /Clearly distinct by ear: 33\.3 % \(1\/3\)/);
  } finally {
    run.drop();
  }
});
