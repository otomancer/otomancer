// The Factory Patches as Plugin preset states, generated at build time from content/factory (docs/plugin-presets.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, encodePatchJson } from '../../schema/src/index.ts';
import { buildFactoryPresets, presetsSource } from '../lib/pluginPresets.ts';
import { root } from '../lib/render.ts';

const factoryDir = join(root, 'content/factory');
const factoryFiles = readdirSync(factoryDir).filter((f) => f.endsWith('.json')).sort();

/** The saved-state layout of docs/plugin-state.md, read back independently of the generator. */
function readState(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  let at = 0;
  const u32 = () => ((at += 4), view.getUint32(at - 4, true));
  const f64 = () => ((at += 8), view.getFloat64(at - 8, true));
  const chunk = () => {
    const n = u32();
    at += n;
    return bytes.subarray(at - n, at);
  };
  const magic = text.decode(bytes.subarray(0, 4));
  at = 4;
  const version = u32();
  const flags = u32();
  const params = Array.from({ length: 6 }, f64);
  const slot = () => ({ blob: chunk(), json: text.decode(chunk()), macroNames: Array.from({ length: 4 }, () => text.decode(chunk())) });
  const a = slot();
  const b = slot();
  return { magic, version, flags, params, a, b, rest: bytes.length - at };
}

test('one preset per Factory Patch file, named as the Patch, in file order', () => {
  const presets = buildFactoryPresets(factoryDir);
  assert.equal(presets.length, 25);
  assert.equal(presets.length, factoryFiles.length);
  presets.forEach((p, i) => {
    const file = JSON.parse(readFileSync(join(factoryDir, factoryFiles[i]!), 'utf8'));
    assert.equal(p.name, file.patch.name);
    assert.equal(p.id, file.id);
  });
  assert.equal(new Set(presets.map((p) => p.id)).size, presets.length);
  assert.ok(presets.some((p) => p.name === 'Glacier Pad'));
});

test('a preset is a saved state: Patch A as the blob the core plays, its JSON untouched, its Macro names; no Patch B, Morph off', () => {
  const presets = buildFactoryPresets(factoryDir);
  presets.forEach((p, i) => {
    const text = readFileSync(join(factoryDir, factoryFiles[i]!), 'utf8');
    const file = JSON.parse(text);
    const s = readState(p.state);
    assert.equal(s.magic, 'OTMS');
    assert.equal(s.version, 1);
    assert.equal(s.flags, 0, 'Morph off');
    assert.equal(s.rest, 0);
    assert.deepEqual(s.a.blob, new Uint8Array(encodePatchJson(definition, file.patch)));
    assert.equal(s.a.json, text, 'the factory file, byte for byte');
    assert.deepEqual(s.a.macroNames, file.patch.macros.map((m: { name: string }) => m.name));
    assert.equal(s.b.blob.length, 0);
    assert.equal(s.b.json, '');
    assert.deepEqual(s.b.macroNames, ['', '', '', '']);
  });
});

test('the Macro positions of the preset are the Patch\'s own; Morph position and output volume are at rest', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-presets-'));
  try {
    const base = JSON.parse(readFileSync(join(factoryDir, 'glacier-pad.json'), 'utf8'));
    base.patch.macros.forEach((m: { value: number }, i: number) => (m.value = [0.25, 0.5, 0.75, 1][i]!));
    writeFileSync(join(dir, 'glacier-pad.json'), JSON.stringify(base));
    const [p] = buildFactoryPresets(dir);
    assert.deepEqual(readState(p!.state).params, [0.25, 0.5, 0.75, 1, 0, 0]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the generation is deterministic and the C++ source carries every preset', () => {
  const a = buildFactoryPresets(factoryDir);
  const b = buildFactoryPresets(factoryDir);
  assert.deepEqual(a, b);
  const source = presetsSource(a);
  assert.equal(source, presetsSource(b));
  assert.match(source, /generated|Generated/);
  for (const p of a) {
    assert.ok(source.includes(`"${p.id}"`), p.id);
    assert.ok(source.includes(`"${p.name}"`), p.name);
  }
});

test('a directory with no Patch, or a Patch with no name, is an error: nothing is generated silently empty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-presets-'));
  try {
    assert.throws(() => buildFactoryPresets(dir), /no Factory Patch/);
    writeFileSync(join(dir, 'x.json'), JSON.stringify({ id: 'factory:x', patch: { name: '', macros: [] } }));
    assert.throws(() => buildFactoryPresets(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
