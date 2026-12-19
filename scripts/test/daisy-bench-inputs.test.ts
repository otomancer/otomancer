// The benchmark's inputs: the fixed note script, the Patch conversion shared by the firmware and the host tool, the
// determinism of the script, and the choice of the heaviest factory Patch. Uses build/core/llm_bench (pnpm test:core).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, encodePatchJson, initPatch } from '../../schema/src/index.ts';
import { loadFactoryPatches, llmBench, noteScriptPath } from '../daisy-bench/prepare.ts';
import { candidateCommands, pickHeaviest } from '../daisy-bench/rank.ts';
import { parseReport } from '../daisy-bench/report.ts';
import {
  BENCH_BLOCK, BENCH_SAMPLE_RATE, formatNoteScriptHeader, formatPatchBlobHeader, formatResolvedScript, inputsHash, parseNoteScript, parsePatchBlobHeader,
} from '../daisy-bench/script.ts';

const scriptText = readFileSync(noteScriptPath, 'utf8');

function runBench(blob: Uint8Array, script = parseNoteScript(scriptText), extra: string[] = []): string {
  assert.ok(existsSync(llmBench), `${llmBench} is missing: run "pnpm test:core" first`);
  const dir = mkdtempSync(join(tmpdir(), 'llm-bench-test-'));
  try {
    writeFileSync(join(dir, 'p.bin'), blob);
    writeFileSync(join(dir, 's.txt'), formatResolvedScript(script));
    const r = spawnSync(llmBench, ['--patch-blob', join(dir, 'p.bin'), '--script', join(dir, 's.txt'), ...extra], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    return r.stdout;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the note script holds 8 notes and a measuring window inside the run, at exact frames', () => {
  const s = parseNoteScript(scriptText);
  assert.equal(s.events.filter((e) => e.kind === 'on').length, 8);
  assert.equal(s.events[1]!.frame, 480); // 0.01 s at 48 kHz
  assert.equal(s.measureFrom, 72000);
  assert.equal(s.untilFrame, 240000);
  assert.ok(s.events.every((e) => e.frame < s.measureFrom));
  assert.throws(() => parseNoteScript('0 on 48 100\nuntil 1\nmeasure 2'), /after/);
  assert.throws(() => parseNoteScript('0 on 200 100\nmeasure 1\nuntil 2'), /note/);
  assert.throws(() => parseNoteScript('0 on 48 100'), /measure/);
});

test('the generated Patch header carries exactly the bytes of the Patch JSON conversion, and the generated script header the same events', () => {
  const patch = loadFactoryPatches().find((p) => p.id === 'factory:glacier-pad')!;
  const blob = new Uint8Array(encodePatchJson(definition, patch.patch));
  const header = formatPatchBlobHeader(blob, patch.id);
  assert.deepEqual(parsePatchBlobHeader(header), blob);
  assert.match(header, new RegExp(`kPatchBlobSize = ${blob.length};`));
  assert.match(header, /"factory:glacier-pad"/);
  const script = parseNoteScript(scriptText);
  const h = formatNoteScriptHeader(script);
  assert.equal([...h.matchAll(/\{(\d+)u, ([01])u, (\d+)u, (\d+)u\}/g)].length, script.events.length);
  assert.match(h, /kMeasureFrom = 72000u/);
  assert.match(h, /kBlock = 48;/);
});

test('the core accepts the converted blob of every factory Patch, and the runner hashes the same inputs the converter does', () => {
  for (const p of loadFactoryPatches()) {
    const blob = new Uint8Array(encodePatchJson(definition, p.patch));
    const report = parseReport(runBench(blob, undefined, ['--patch-id', p.id, '--only', 'voices-8']));
    assert.equal(report.errors.length, 0, p.id);
    assert.equal(report.inputs, inputsHash(blob, parseNoteScript(scriptText), BENCH_SAMPLE_RATE, BENCH_BLOCK), `${p.id}: input hash`);
    assert.equal(report.voices, 8, 'the host tool is built at the Daisy polyphony');
  }
});

test('the note script is deterministic: the same Patch and script render the same audio, run after run', () => {
  const blob = new Uint8Array(encodePatchJson(definition, loadFactoryPatches().find((p) => p.id === 'factory:glacier-pad')!.patch));
  const sums = [0, 1].map(() => {
    const r = parseReport(runBench(blob, undefined, ['--only', 'voices-8']));
    return r.runs['voices-8']!.checksum;
  });
  assert.equal(sums[0], sums[1]);
  assert.match(sums[0]!, /^0x[0-9a-f]{8}$/);
  // and it is sensitive: a different Patch gives a different checksum
  const other = parseReport(runBench(new Uint8Array(encodePatchJson(definition, initPatch(definition))), undefined, ['--only', 'voices-8']));
  assert.notEqual(other.runs['voices-8']!.checksum, sums[0]);
});

test('the 8-note script makes 8 voices sound on a poly Patch and fewer notes fewer voices', () => {
  const blob = new Uint8Array(encodePatchJson(definition, loadFactoryPatches().find((p) => p.id === 'factory:glacier-pad')!.patch));
  const r = parseReport(runBench(blob));
  assert.deepEqual(['voices-0', 'voices-1', 'voices-2', 'voices-4', 'voices-8'].map((n) => r.runs[n]!.peakVoices), [0, 1, 2, 4, 8]);
  assert.ok(r.runs['fx-only']);
});

test('the heaviest Patch is the highest native cost among Patches that reach 8 voices; near-ties and short Patches are reported', () => {
  const sel = pickHeaviest([
    { id: 'a', nsPerSample: 100, peakVoices: 8 },
    { id: 'b', nsPerSample: 300, peakVoices: 8 },
    { id: 'c', nsPerSample: 900, peakVoices: 1 }, // mono: never the 8-voice worst case
  ]);
  assert.equal(sel.chosen.id, 'b');
  assert.deepEqual(sel.ranking.map((c) => c.id), ['b', 'a']);
  assert.match(sel.warnings.join('\n'), /c excluded/);
  const tie = pickHeaviest([{ id: 'a', nsPerSample: 100, peakVoices: 8 }, { id: 'b', nsPerSample: 102, peakVoices: 8 }]);
  assert.equal(tie.chosen.id, 'b');
  assert.match(tie.warnings.join('\n'), /within 5 %/);
  assert.throws(() => pickHeaviest([{ id: 'a', nsPerSample: 1, peakVoices: 2 }]), /8 sounding voices/);
});

test('the top candidates are listed with a command each, in native rank order', () => {
  const ranking = [{ id: 'x', nsPerSample: 3, peakVoices: 8 }, { id: 'y', nsPerSample: 2, peakVoices: 8 }, { id: 'z', nsPerSample: 1, peakVoices: 8 }];
  const cmds = candidateCommands(ranking, 2);
  assert.equal(cmds.length, 2);
  assert.match(cmds[0]!, /--patch x .*rank 1/);
  assert.match(cmds[1]!, /--patch y .*rank 2/);
});
