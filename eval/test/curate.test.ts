// The curator's tools: a chosen Variation becomes a factory content file, and the whole set is validated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PatchJson } from '@llm-synth/schema';
import { add, check, formatReport, readFactoryFiles, renderLufs, sync } from '../src/curate.ts';
import type { Locations } from '../src/curate.ts';
import { bundledSlugs, levelPatch, sentenceCount, syncBundle } from '../src/factorySet.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** A scratch copy of content/ and of the bundle file: the real ones are never touched. */
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'llm-curate-'));
  cpSync(join(ROOT, 'content'), join(dir, 'content'), { recursive: true });
  cpSync(join(ROOT, 'web/src/factory/factory.ts'), join(dir, 'factory.ts'));
  const at: Locations = { content: join(dir, 'content'), bundle: join(dir, 'factory.ts') };
  // The tests start from the set as it was before the batch: Init and the few-shot slots, with every batch slot empty.
  const setFile = join(at.content, 'factory-set.json');
  const set = JSON.parse(readFileSync(setFile, 'utf8')) as { slots: { fewShot?: boolean; slug: string | null; freezeOnRelease?: boolean }[] };
  for (const slot of set.slots) {
    if (slot.fewShot || slot.slug === null) continue;
    rmSync(join(at.content, 'factory', `${slot.slug}.json`), { force: true });
    slot.slug = null;
    delete slot.freezeOnRelease;
  }
  writeFileSync(setFile, `${JSON.stringify(set, null, 2)}\n`);
  sync(at);
  const candidate = (edit: (file: { patch: PatchJson; provenance: { prompt?: string; explanation?: string } }) => void = () => {}) => {
    // A "Variation" of the run directory's shape, too loud and with a name the set does not have yet.
    const base = JSON.parse(readFileSync(join(ROOT, 'content/factory/glacier-pad.json'), 'utf8')) as { patch: PatchJson; provenance: { prompt?: string; explanation?: string } };
    const file = { patch: structuredClone(base.patch), provenance: { prompt: 'whatever the model was asked', explanation: 'Slow shifting colours stand for the mosaic. Thaw and Dawn open the tone while Endless and Shimmer add space.' } };
    file.patch.name = 'Melting Mosaic';
    file.patch.engine.voice.level = 4;
    edit(file);
    const path = join(dir, 'variation.json');
    writeFileSync(path, JSON.stringify(file));
    return path;
  };
  return { at, candidate, drop: () => rmSync(dir, { recursive: true, force: true }), dir };
}

test('add levels with voice.level only, writes the factory file, records the slug and bundles it', () => {
  const s = scratch();
  try {
    const result = add(s.at, { slot: 2, from: s.candidate(), slug: 'melting-mosaic' });
    assert.ok(result.ok, JSON.stringify(result));
    assert.ok(Math.abs(result.lufs! + 18) <= 1, `${result.lufs} LUFS`);

    const written = JSON.parse(readFileSync(join(s.at.content, 'factory/melting-mosaic.json'), 'utf8')) as { id: string; patch: PatchJson; provenance: object };
    assert.equal(written.id, 'factory:melting-mosaic');
    const original = JSON.parse(readFileSync(join(ROOT, 'content/factory/glacier-pad.json'), 'utf8')).patch as PatchJson;
    assert.notEqual(written.patch.engine.voice.level, 4, 'it was levelled');
    // Nothing but the name (set by the curator) and voice.level differs.
    const bare = (p: PatchJson) => ({ ...p, name: '', engine: { ...p.engine, voice: { ...p.engine.voice, level: 0 } } });
    assert.deepEqual(bare(written.patch), bare(original));
    assert.ok(Math.abs(renderLufs(written.patch)! + 18) <= 1);

    // The Prompt is the slot's, whatever the Variation was asked.
    const slots = JSON.parse(readFileSync(join(s.at.content, 'factory-set.json'), 'utf8')) as { slots: { slot: number; slug: string | null; prompt: string }[] };
    assert.equal(slots.slots[1]!.slug, 'melting-mosaic');
    assert.equal((slots.slots[1] as { freezeOnRelease?: boolean }).freezeOnRelease, true, 'the slug is marked to be frozen on release');
    assert.deepEqual(written.provenance, { prompt: slots.slots[1]!.prompt, explanation: 'Slow shifting colours stand for the mosaic. Thaw and Dawn open the tone while Endless and Shimmer add space.' });
    // Bundled in slot order: slot 1 before slot 2 before slot 10.
    const bundle = readFileSync(s.at.bundle, 'utf8');
    assert.ok(bundle.indexOf('glacier-pad.json') < bundle.indexOf('melting-mosaic.json') && bundle.indexOf('melting-mosaic.json') < bundle.indexOf('rubber-bass.json'));
    assert.deepEqual(bundledSlugs(bundle).slice(0, 4), ['init', 'glacier-pad', 'melting-mosaic', 'rubber-bass']);

    const report = check(s.at, null);
    assert.equal(report.rows[1]!.status, 'ok');
    assert.deepEqual(report.general, []);
  } finally {
    s.drop();
  }
});

test('add refuses, and writes nothing, for each rule of the factory Patch', () => {
  type Edit = (f: { patch: PatchJson; provenance: { prompt?: string; explanation?: string } }) => void;
  const cases: [string, Edit, RegExp][] = [
    ['a Macro with no targets', (f) => void (f.patch.macros[2].targets = []), /Macro 3 has no targets/],
    ['an unnamed Macro', (f) => void (f.patch.macros[0].name = ' '), /Macro 1 has no name/],
    ['only 3 Macros', (f) => void f.patch.macros.pop(), /macros: needs at least 4/],
    ['a Pattern the table does not ask for', (f) => void (f.patch.pattern = { ...f.patch.pattern, mode: 'arp' }), /Pattern mode is arp, the table says off/],
    ['a name of 4 words', (f) => void (f.patch.name = 'Four Word Long Name'), /1-3/],
    ['a name already in the set', (f) => void (f.patch.name = 'glacier pad'), /not unique/],
    ['an Explanation that leaves a Macro unnamed', (f) => void (f.provenance.explanation = 'Slow shifting colours stand for the mosaic. Thaw and Dawn open the tone.'), /does not name the Macro.*Endless/],
    ['no Explanation', (f) => void delete f.provenance.explanation, /no Explanation/],
    ['a one-sentence Explanation', (f) => void (f.provenance.explanation = 'Just one.'), /2-4/],
  ];
  for (const [label, edit, expected] of cases) {
    const s = scratch();
    try {
      const result = add(s.at, { slot: 2, from: s.candidate(edit), slug: 'melting-mosaic' });
      assert.ok(!result.ok && result.problems.some((p) => expected.test(p)), `${label}: ${JSON.stringify(result)}`);
      assert.ok(!existsSync(join(s.at.content, 'factory/melting-mosaic.json')), label);
      assert.equal(JSON.parse(readFileSync(join(s.at.content, 'factory-set.json'), 'utf8')).slots[1].slug, null, label);
    } finally {
      s.drop();
    }
  }
});

test('a Pattern slot needs its Pattern; a few-shot slot, a taken slug and a re-slug are refused', () => {
  const s = scratch();
  try {
    const result = add(s.at, { slot: 4, from: s.candidate(), slug: 'stone-hum' });
    assert.ok(!result.ok && result.problems.some((p) => /Pattern mode is off, the table says drone/.test(p)));
    const fewShot = add(s.at, { slot: 1, from: s.candidate(), slug: 'other' });
    assert.ok(!fewShot.ok && /few-shot/.test(fewShot.problems[0]!));
    const taken = add(s.at, { slot: 2, from: s.candidate(), slug: 'rubber-bass' });
    assert.ok(!taken.ok && /already taken/.test(taken.problems[0]!));
    const bad = add(s.at, { slot: 2, from: s.candidate(), slug: 'Not A Slug' });
    assert.ok(!bad.ok && /not a slug/.test(bad.problems[0]!));

    assert.ok(add(s.at, { slot: 2, from: s.candidate(), slug: 'melting-mosaic' }).ok);
    const again = add(s.at, { slot: 2, from: s.candidate((f) => void (f.patch.name = 'Other Name')), slug: 'moving-mosaic' });
    assert.ok(!again.ok && /frozen on release/.test(again.problems[0]!));
    assert.ok(add(s.at, { slot: 2, from: s.candidate((f) => void (f.patch.name = 'Other Name')), slug: 'moving-mosaic', force: true }).ok);
    // The replaced slug leaves no orphan file, and the bundle follows.
    assert.ok(!existsSync(join(s.at.content, 'factory/melting-mosaic.json')));
    assert.ok(existsSync(join(s.at.content, 'factory/moving-mosaic.json')));
    assert.deepEqual(bundledSlugs(readFileSync(s.at.bundle, 'utf8')).slice(0, 3), ['init', 'glacier-pad', 'moving-mosaic']);
    assert.deepEqual(check(s.at, null).general, []);
  } finally {
    s.drop();
  }
});

test('levelPatch changes voice.level only, to -18 LUFS, and says so when the range is not enough', () => {
  const patch = { schemaVersion: 1, name: 'x', tempo: 120, engine: { voice: { level: -14, glide: 0 } }, macros: [], pattern: null } as unknown as PatchJson;
  // A fake core where 1 dB of level is 1 LU.
  const out = levelPatch(patch, (p) => -30 + (p.engine.voice.level + 14));
  assert.equal(out.engine.voice.level, -2);
  assert.deepEqual({ ...out, engine: { voice: { ...out.engine.voice, level: 0 } } }, { ...patch, engine: { voice: { glide: 0, level: 0 } } });
  assert.equal(patch.engine.voice.level, -14, 'the input is not mutated');
  assert.throws(() => levelPatch(patch, () => -60), /limit|reference/);
  assert.throws(() => levelPatch(patch, () => null), /silent/);
});

test('sentences are counted on terminal punctuation', () => {
  assert.equal(sentenceCount('One. Two! Three? '), 3);
  assert.equal(sentenceCount('Version 1.5 is fine. Yes.'), 2);
});

test('the report names the missing slots, and a set with any gap is not complete', () => {
  const s = scratch();
  try {
    const report = check(s.at, null);
    assert.equal(report.ok, false);
    assert.deepEqual(report.missing, [2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 17, 18, 19, 21, 22, 23, 24]);
    const text = formatReport(report);
    assert.match(text, /4 of 24 slots ready; still missing: 2, 3, 4/);
    assert.match(text, /NOT complete/);
    // A broken Patch is INVALID, not missing.
    const file = join(s.at.content, 'factory/rubber-bass.json');
    const broken = JSON.parse(readFileSync(file, 'utf8'));
    broken.patch.macros[1].targets = [];
    writeFileSync(file, JSON.stringify(broken));
    assert.match(formatReport(check(s.at, null)), /INVALID 10[\s\S]*Macro 2 has no targets/);
    // A file no slot owns, and a file missing from the bundle, are reported.
    cpSync(join(ROOT, 'content/factory/radio-static.json'), join(s.at.content, 'factory/stray.json'));
    assert.match(formatReport(check(s.at, null)), /stray.json belongs to no slot/);
    assert.ok(readFactoryFiles(s.at).has('stray'));
  } finally {
    s.drop();
  }
});

test('the real set, as CI sees it: what exists is valid, levelled and bundled; gaps are not an error', () => {
  const at: Locations = { content: join(ROOT, 'content'), bundle: join(ROOT, 'web/src/factory/factory.ts') };
  const report = check(at);
  assert.deepEqual(report.general, []);
  assert.deepEqual(report.rows.filter((r) => r.status === 'invalid'), []);
  assert.ok(report.rows.filter((r) => r.status === 'ok').length >= 4);
});

test('the bundle names its imports by position, so any valid slug bundles: leading digits, reserved words, look-alikes', () => {
  const source = '// factory-imports:start\n// factory-imports:end\n// factory-asset:start\n// factory-asset:end\n';
  const slugs = ['3d-pad', 'class', 'x-1', 'x1', 'init-entry', 'init'];
  const out = syncBundle(source, slugs.filter((x) => x !== 'init'));
  const names = [...out.matchAll(/^import (\w+) from/gm)].map((m) => m[1]!);
  assert.equal(names.length, 6);
  assert.equal(new Set(names).size, 6);
  for (const n of names) assert.match(n, /^[A-Za-z_$][\w$]*$/);
  assert.ok(!names.includes('class'));
  assert.deepEqual(bundledSlugs(out), ['init', '3d-pad', 'class', 'x-1', 'x1', 'init-entry']);
  const asset = /factoryAsset: readonly AssetEntry\[\] = \[(.*)\]/.exec(out)![1]!.split(', ');
  assert.deepEqual(asset, names);
});

test('a failing bundle sync leaves nothing changed: no file, no slug', () => {
  const s = scratch();
  try {
    const bundle = readFileSync(s.at.bundle, 'utf8');
    writeFileSync(s.at.bundle, bundle.replace('// factory-asset:start', '// gone'));
    const before = readFileSync(join(s.at.content, 'factory-set.json'), 'utf8');
    const result = add(s.at, { slot: 2, from: s.candidate(), slug: 'melting-mosaic' });
    assert.ok(!result.ok && result.problems.some((p) => /markers/.test(p)), JSON.stringify(result));
    assert.ok(!existsSync(join(s.at.content, 'factory/melting-mosaic.json')));
    assert.equal(readFileSync(join(s.at.content, 'factory-set.json'), 'utf8'), before);
    assert.ok(!readFileSync(s.at.bundle, 'utf8').includes('melting-mosaic'));
  } finally {
    s.drop();
  }
});
