// The run function end to end: scripted provider at the network seam, production `llm` module, mapping and validation
// above it, the native render tool below. The run directory is what is asserted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition } from '@otomancer/schema';
import { CONTRACT_VERSION } from '../../web/src/llm/compose.ts';
import type { GenerationRecord } from '../../web/src/llm/record.ts';
import { loadPromptSet } from '../src/promptSet.ts';
import { runEvaluation } from '../src/run.ts';
import type { RunDeps, RunOptions } from '../src/run.ts';
import { answer, patchFor, scriptedProvider } from './support/provider.ts';

const KEY = 'sk-test-SENTINEL-0123456789';
const MODEL = 'vendor/model:7b';

async function run(options: Partial<RunOptions> = {}, provider = scriptedProvider(), deps: Partial<RunDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'llm-eval-'));
  const logged: string[] = [];
  const outcome = await runEvaluation(
    { provider: 'openai', model: MODEL, runsDir: root, only: ['pad-concrete-1'], ...options },
    { fetchFn: provider.fetchFn, env: { OPENAI_API_KEY: KEY }, now: () => new Date('2026-12-19T10:00:00Z'), log: (l) => void logged.push(l), ...deps },
  );
  const read = <T>(path: string): T => JSON.parse(readFileSync(join(outcome.dir, path), 'utf8')) as T;
  return { ...outcome, root, logged, calls: provider.calls, read, text: (p: string) => readFileSync(join(outcome.dir, p), 'utf8'), drop: () => rmSync(root, { recursive: true, force: true }) };
}

/** Every file under a directory, as bytes: a key must not be anywhere, renders included. */
function everyFile(dir: string): Buffer[] {
  return readdirSync(dir).flatMap((f) => {
    const path = join(dir, f);
    return statSync(path).isDirectory() ? everyFile(path) : [readFileSync(path)];
  });
}

test('a run writes records in the app format, Patches, renders, metrics and a report, under its identity', async () => {
  const r = await run();
  try {
    assert.equal(r.dir, join(r.root, '2026-12-19_vendor-model-7b'));
    // 4 Variations in distinct directions, then the repeat of Variation 1 for the noise floor.
    assert.deepEqual(r.calls.map((c) => c.direction), [0, 1, 2, 3, 0]);
    assert.ok(r.calls.every((c) => c.user.includes('a soft detuned string pad with a long release')));

    const meta = r.read<{ identity: object; complete: boolean; unconstrained: boolean }>('run.json');
    assert.deepEqual(meta.identity, { promptSetVersion: 1, contractVersion: CONTRACT_VERSION, schemaVersion: definition.schemaVersion, provider: 'openai', model: MODEL, effort: 'low' });
    assert.equal(meta.complete, true);
    assert.equal(meta.unconstrained, false);

    const [record, ...more] = r.read<GenerationRecord[]>('records.json');
    assert.equal(more.length, 0);
    assert.equal(record!.kind, 'new');
    assert.equal(record!.text, 'a soft detuned string pad with a long release');
    assert.equal(record!.model, MODEL);
    assert.deepEqual(record!.variations.map((v) => v.direction), ['faithful', 'timbre', 'movement', 'space']);
    assert.deepEqual(record!.variations[0]!.usage, { inputTokens: 5000, cachedInputTokens: 4000, outputTokens: 1000 });
    assert.equal(record!.variations[0]!.costEstimate, null, 'no price given: none is guessed');
    for (const v of record!.variations) {
      assert.equal(v.outcome.kind, 'ok');
      const id = (v.outcome as { entryId: string }).entryId;
      assert.equal(r.read<{ patch: { name: string }; provenance: { prompt: string } }>(`patches/${id}.json`).patch.name, 'Soft Glow');
      assert.equal(readFileSync(join(r.dir, `renders/${id}.wav`)).toString('latin1', 0, 4), 'RIFF');
    }
    assert.equal(readdirSync(join(r.dir, 'renders')).length, 4, 'the noise-floor repeat is not rendered');
    assert.match(r.text('report.md'), /vendor\/model:7b/);
  } finally {
    r.drop();
  }
});

test('metrics: render checks and loudness per Variation, distinctness against the noise floor, cost from a given price', async () => {
  const r = await run({ price: { input: 2, cachedInput: 0.5, output: 10 } });
  try {
    const { prompts } = r.read<{ prompts: any[] }>('results.json');
    const [first] = prompts[0].variations;
    assert.equal(typeof first.render.lufs, 'number');
    assert.deepEqual(Object.keys(first.render.checks).sort(), ['inWindow', 'noClipping', 'noNaN', 'nonSilent']);
    assert.equal(first.render.checks.noNaN, true);
    assert.equal(first.language.identified, 'en');
    // 1000 uncached at $2, 4000 cached at $0.50 and 1000 output at $10, per million.
    assert.ok(Math.abs(first.costEstimate - 0.014) < 1e-12);
    assert.ok(prompts[0].distinctness.meanPairwise > 0);
    assert.equal(prompts[0].distinctness.noise, 0, 'the scripted provider answers the repeat identically');
    const metrics = r.read<any>('metrics.json');
    assert.equal(metrics.variations, 4);
    assert.equal(metrics.successAfterRetry.share, 1);
    assert.ok(Math.abs(metrics.cost.total - 0.07) < 1e-12, 'the repeat costs money too');
  } finally {
    r.drop();
  }
});

test('a failed attempt is retried by the production policy and counted by class; a second failure is final', async () => {
  const provider = scriptedProvider((a, n) => (n === 0 || a.direction === 1 ? { text: '{"engine":' } : { text: answer(patchFor(a.direction)) }));
  const r = await run({ noiseFloor: false }, provider);
  try {
    assert.equal(r.calls.length, 6);
    const metrics = r.read<any>('metrics.json');
    assert.deepEqual(metrics.successAfterRetry, { ok: 3, total: 4, share: 0.75 });
    assert.equal(metrics.successFirstTry.ok, 2);
    assert.deepEqual(metrics.failureClasses, { invalid_json: 1 });
    assert.deepEqual(metrics.attemptFailures, { invalid_json: 3 });
    const [record] = r.read<GenerationRecord[]>('records.json');
    assert.deepEqual(record!.variations[1]!.outcome, { kind: 'failed', failure: 'invalid_json' });
    assert.equal(record!.variations[1]!.retries, 1);
  } finally {
    r.drop();
  }
});

test('a Refinement sends the starting Patch and its text chain, and undeclared changes are restored and counted', async () => {
  const provider = scriptedProvider((a) => ({ text: answer(patchFor(a.direction), 'arrays', { refinement: true }) }));
  const r = await run({ only: ['refine-darker'], noiseFloor: false }, provider);
  try {
    assert.match(r.calls[0]!.user, /^Refine the current Patch\.\nInstruction: make it darker/);
    assert.match(r.calls[0]!.user, /Original Prompt: a gentle warm pad for a quiet evening/);
    const [record] = r.read<GenerationRecord[]>('records.json');
    assert.equal(record!.kind, 'refinement');
    assert.deepEqual(record!.variations[0]!.validationReport.map((c) => [c.kind, c.path]), [['restored', 'macros']]);
    assert.equal(r.read<any>('metrics.json').corrections.restored, 4);
    const start = loadPromptSet().prompts.find((p) => p.id === 'refine-darker')!.source!;
    const id = (record!.variations[0]!.outcome as { entryId: string }).entryId;
    const made = r.read<any>(`patches/${id}.json`);
    assert.deepEqual(made.patch.macros, start.patch.macros);
    assert.deepEqual(made.provenance.refinements, ['make it darker']);
  } finally {
    r.drop();
  }
});

test('--unconstrained forces plain JSON mode on every call, and the report says so', async () => {
  const r = await run({ unconstrained: true });
  try {
    for (const c of r.calls) assert.deepEqual(JSON.parse(c.body).text.format, { type: 'json_object' });
    assert.ok(r.dir.endsWith('_unconstrained'));
    assert.equal(r.read<any>('run.json').unconstrained, true);
    assert.equal(r.read<GenerationRecord[]>('records.json')[0]!.variations[0]!.unconstrained, true);
    assert.equal(r.read<any>('metrics.json').unconstrainedCalls, 4);
  } finally {
    r.drop();
  }
});

test('a rejected schema switches to unconstrained mode, and the model is remembered for the rest of the run', async () => {
  const provider = scriptedProvider((a) =>
    JSON.parse(a.body).text.format.type === 'json_schema' ? { status: 400, body: '{"error":{"message":"schema too complex"}}' } : { text: answer(patchFor(a.direction)) },
  );
  const r = await run({ only: ['pad-concrete-1', 'pad-concrete-2'], noiseFloor: false }, provider);
  try {
    assert.equal(r.calls.filter((c) => JSON.parse(c.body).text.format.type === 'json_schema').length, 4, 'the second Prompt starts unconstrained');
    assert.equal(r.read<any>('metrics.json').successAfterRetry.share, 1);
  } finally {
    r.drop();
  }
});

test('a second run of the same day and model gets its own directory', async () => {
  const first = await run({ noiseFloor: false });
  try {
    const second = await run({ noiseFloor: false, runsDir: first.root });
    assert.equal(second.dir, `${first.dir}-2`);
  } finally {
    first.drop();
  }
});

test('the key is read from the environment, sent in a header, and written nowhere', async () => {
  // A hostile provider echoes the key in an error and in the answer's own texts.
  const provider = scriptedProvider((a) =>
    a.direction === 0 ? { status: 500, body: JSON.stringify({ error: { message: `bad key ${KEY}` } }) } : { text: answer(patchFor(a.direction), 'arrays', { explanation: `The key is ${KEY}.` }) },
  );
  const r = await run({}, provider);
  try {
    assert.ok(r.calls.every((c) => c.headers.authorization === `Bearer ${KEY}` && !c.body.includes(KEY) && !c.url.includes(KEY)));
    for (const bytes of everyFile(r.root)) assert.equal(bytes.includes(KEY), false);
    assert.ok(!r.logged.join('\n').includes(KEY));
    assert.match(r.logged.join('\n'), /3\/4 ok; network \(.*\[redacted\]\)/);
    assert.match(r.text('patches/pad-concrete-1_v2.json'), /The key is \[redacted\]/);
  } finally {
    r.drop();
  }
});

test('a missing key names the variable and calls nobody', async () => {
  const provider = scriptedProvider();
  await assert.rejects(run({}, provider, { env: {} }), /OPENAI_API_KEY/);
  assert.equal(provider.calls.length, 0);
});

test('a rejected key stops the run at once and leaves no run directory', async () => {
  const provider = scriptedProvider(() => ({ status: 401, body: '{}' }));
  const root = mkdtempSync(join(tmpdir(), 'llm-eval-'));
  try {
    await assert.rejects(run({ runsDir: root, only: undefined }, provider), /rejected the key/);
    assert.equal(provider.calls.length, 4);
    assert.equal(existsSync(join(root, '2026-12-19_vendor-model-7b')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a saved-endpoint base URL is refused with credentials in it, and for a first-party provider', async () => {
  await assert.rejects(run({ provider: 'custom', baseUrl: 'https://user:secret@example.test/v1' }), /base URL/i);
  await assert.rejects(run({ provider: 'openai', baseUrl: 'https://example.test/v1' }), /base URL/i);
  await assert.rejects(run({ only: ['nope'] }), /nope/);
});

test('a short key is redacted too, from what the model wrote and from what is printed', async () => {
  const short = 'q7#';
  const provider = scriptedProvider((a) =>
    a.direction === 0
      ? { status: 500, body: JSON.stringify({ error: { message: `bad key ${short}` } }) }
      : { text: answer({ ...patchFor(a.direction), name: `Glow ${short}` }, 'arrays', { explanation: `The key is ${short}, so the pad swells in slowly.` }) },
  );
  const r = await run({ noiseFloor: false }, provider, { env: { OPENAI_API_KEY: short } });
  try {
    const patch = r.read<{ patch: { name: string }; provenance: { explanation: string } }>('patches/pad-concrete-1_v2.json');
    assert.equal(patch.patch.name, 'Glow [redacted]');
    assert.equal(patch.provenance.explanation, 'The key is [redacted], so the pad swells in slowly.');
    for (const f of ['records.json', 'results.json', 'run.json', 'report.md']) assert.ok(!r.text(f).includes(short), f);
    assert.ok(!r.logged.join('\n').includes(short));
    assert.match(r.logged.join('\n'), /bad key \[redacted\]/);
  } finally {
    r.drop();
  }
});

test('run 0, the factory batch: 20 slot Prompts, 4 Variations each, no noise floor, records kept, no bar verdict', async () => {
  const r = await run({ batch: 'factory', only: undefined });
  try {
    assert.equal(r.dir, join(r.root, '2026-12-19_vendor-model-7b_run0'));
    assert.equal(r.calls.length, 80, '20 slots x 4 Variations, no repeat');
    const meta = r.read<{ identity: { promptSetVersion: number }; batch: string; noiseFloor: boolean; partial: boolean; complete: boolean }>('run.json');
    assert.equal(meta.batch, 'factory');
    assert.equal(meta.noiseFloor, false);
    assert.equal(meta.complete, true);
    const records = r.read<GenerationRecord[]>('records.json');
    assert.deepEqual(records.map((x) => x.id).slice(0, 3), ['slot-02', 'slot-03', 'slot-04']);
    assert.equal(records.length, 20);
    assert.ok(records.every((x) => x.variations.length === 4));
    assert.ok(existsSync(join(r.dir, 'patches/slot-02_v1.json')));
    const report = r.text('report.md');
    assert.match(report, /run 0/i);
    assert.doesNotMatch(report, /Default bar: (pass|fail)/);
  } finally {
    r.drop();
  }
});
