// The render CLI end to end: Patch JSON in, report (and WAV) out, exit code from the render checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, initPatch } from '../../schema/src/index.ts';
import { checkedPatches, root, runNative, unwrapPatch } from '../lib/render.ts';

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(root, 'core/tests/patches/negative', `${name}.json`), 'utf8'));
const tmp = (): string => mkdtempSync(join(tmpdir(), 'llm-render-test-'));
const CHECK = ['--check', '--expect-lufs', '-18', '--tolerance', '1'];

test('the standard signal on Init reports a measured, clean render at -18 LUFS +- 1', () => {
  const r = runNative(initPatch(definition), CHECK);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = r.report!;
  assert.ok(Math.abs(report.lufs! + 18) <= 1, `lufs ${report.lufs}`);
  assert.ok(report.truePeakDbtp! <= 0);
  assert.equal(report.nonSilent, true);
  assert.equal(report.nonFinite, 0);
  assert.equal(report.sampleRate, 48000);
  assert.deepEqual(report.failures, []);
});

test('a silent Patch fails the checks and says why', () => {
  const r = runNative(fixture('silent'), CHECK);
  assert.equal(r.status, 1);
  assert.equal(r.report!.nonSilent, false);
  assert.match(r.report!.failures!.join('\n'), /silent/);
});

test('a loud Patch fails on clipping or loudness; a quiet one on loudness', () => {
  const loud = runNative(fixture('too-loud'), CHECK);
  assert.equal(loud.status, 1);
  assert.match(loud.report!.failures!.join('\n'), /clipping|loudness/);
  const quiet = runNative(fixture('too-quiet'), CHECK);
  assert.equal(quiet.status, 1);
  assert.match(quiet.report!.failures!.join('\n'), /loudness .* outside/);
});

test('without --check the render is reported but never fails the run', () => {
  const r = runNative(fixture('silent'));
  assert.equal(r.status, 0);
  assert.equal(r.report!.passed, undefined);
});

test('--out writes a WAV and --write-script writes the resolved script; sample rate and seed are reported', () => {
  const dir = tmp();
  try {
    const wav = join(dir, 'out.wav');
    const script = join(dir, 'resolved.txt');
    const r = runNative(initPatch(definition), ['--sample-rate', '44100', '--seed', '9', '--out', wav, '--write-script', script]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.report!.sampleRate, 44100);
    assert.equal(r.report!.seed, 9);
    const bytes = readFileSync(wav);
    assert.equal(bytes.toString('latin1', 0, 4), 'RIFF');
    assert.equal(bytes.length, 44 + r.report!.frames * 8);
    assert.match(readFileSync(script, 'utf8'), /^@0 on 48 100$/m);
    assert.match(readFileSync(script, 'utf8'), new RegExp(`^until @${r.report!.frames}$`, 'm'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an event script drives the render: a single A4 note, tail to silence', () => {
  const dir = tmp();
  try {
    const script = join(dir, 'a4.txt');
    writeFileSync(script, '0 on 69 100\n1 off 69\n');
    const r = runNative(initPatch(definition), ['--script', script]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.report!.seconds > 1 && r.report!.seconds < 2.5, `seconds ${r.report!.seconds}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bad input is a usage error (exit 2), not a failed check', () => {
  const dir = tmp();
  try {
    const script = join(dir, 'bad.txt');
    writeFileSync(script, '0 on 60\n');
    const r = runNative(initPatch(definition), ['--script', script]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /line 1/);
    assert.equal(runNative(initPatch(definition), ['--sample-rate', '8000']).status, 2);
    assert.equal(runNative(initPatch(definition), ['--bogus']).status, 2);
    assert.throws(() => runNative({ engine: { nope: 1 } }), /engine|nope/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the checked set is Init, the fixtures and (later) the factory Patches; negative fixtures are not in it', async () => {
  const { checkedPatches } = await import('../lib/render.ts');
  const names = checkedPatches().map((p) => p.name);
  assert.equal(names[0], 'init');
  assert.ok(names.includes('fixture:saw-short-release'));
  assert.ok(!names.some((n) => n.includes('silent') || n.includes('too-loud')));
});

test('a Patch with provenance is unwrapped, a bare Patch is taken as is', () => {
  assert.deepEqual(unwrapPatch({ patch: { a: 1 }, provenance: {} }), { a: 1 });
  assert.deepEqual(unwrapPatch({ a: 1 }), { a: 1 });
});

test('the checked Patches always include Init and fail loudly when no Patch file is found', () => {
  assert.ok(checkedPatches().some((p) => p.name === 'init'));
  assert.ok(checkedPatches().length > 1);
  const empty = tmp();
  try {
    assert.throws(() => checkedPatches([empty, join(empty, 'missing')]), /no Patch/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test('a missing factory directory is not an error while fixtures exist', () => {
  const dirs = [join(root, 'core/tests/patches'), join(root, 'content/no-such-factory')];
  assert.ok(checkedPatches(dirs).length > 1);
});
