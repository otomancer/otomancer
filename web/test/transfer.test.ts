import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition } from '@llm-synth/schema';
import type { PatchJson } from '@llm-synth/schema';
import { loadInit } from '../src/factory/factory.ts';
import { decodeShare, encodeShare, exportPatch, parseTransfer } from '../src/library/transfer.ts';
import type { Provenance } from '../src/library/entry.ts';

const init = (): PatchJson => structuredClone(loadInit().patch);

/** The worst case of docs/library.md (Share via URL): 16 Pattern steps, 4 x 8 Macro targets, a 6-note chord. */
function worstCase(): PatchJson {
  const p = init() as unknown as Record<string, any>;
  const floats = definition.params.filter((s) => s.type === 'float');
  const pick = (n: number) => floats.slice(n * 8, n * 8 + 8);
  p.name = 'Lunar squirrels in a glass cathedral';
  p.pattern = {
    ...p.pattern,
    mode: 'arp',
    chord: [0, 3, 7, 10, 14, 17],
    swing: 17,
    steps: Array.from({ length: 16 }, (_, i) => ({ offset: (i * 5) % 24 - 12, velocity: 30 + ((i * 37) % 70), gate: 20 + ((i * 13) % 70), probability: 50 + ((i * 11) % 50) })),
  };
  p.macros = [0, 1, 2, 3].map((i) => ({
    name: ['Moon dust', 'Squirrel mood', 'Glass', 'Echo cave'][i],
    value: 0.25 * i,
    targets: pick(i).map((s, j) => ({ param: s.id, amount: ((j * 29) % 200) - 100 })),
  }));
  return p as PatchJson;
}

test('a share link round-trips a Patch losslessly through #p1.<data>', async () => {
  const patch = init();
  const fragment = await encodeShare(patch);
  assert.match(fragment, /^p1\.[A-Za-z0-9_-]+$/);
  const back = await decodeShare(fragment);
  assert.ok(back.ok);
  assert.deepEqual(back.patch, patch);
  assert.deepEqual(back.provenance, undefined);
});

test('a share link carries provenance as text only, and drops local ids', async () => {
  const provenance: Provenance = { prompt: 'a glassy pad', refinements: ['darker'], explanation: 'bright saw', provider: 'anthropic', model: 'm1', links: { generation: 'g-1', variation: 2, source: 'e-9' } };
  const back = await decodeShare(await encodeShare(init(), provenance));
  assert.ok(back.ok);
  assert.deepEqual(back.provenance, { prompt: 'a glassy pad', refinements: ['darker'], explanation: 'bright saw', provider: 'anthropic', model: 'm1' });
});

test('worst-case fragments stay small: about 1.5 KB bare, about 1.9 KB with provenance', async () => {
  const patch = worstCase();
  const checked = parseTransfer(JSON.stringify(patch));
  assert.ok(checked.ok && checked.kind === 'patch', 'the worst-case fixture must itself be a valid Patch');
  const bare = await encodeShare(patch);
  // Prose with little repetition: a Prompt, a two-step chain and an ~800-character Explanation.
  const words = ['lunar', 'dust', 'squirrel', 'glass', 'slow', 'filter', 'sweeps', 'across', 'a', 'detuned', 'pair', 'of', 'saws', 'while', 'the', 'delay', 'smears', 'each', 'note', 'into', 'echo', 'cave', 'and', 'noise', 'adds', 'wind'];
  const prose = (n: number, seed: number) => Array.from({ length: n }, (_, i) => words[(i * 7 + seed * 11 + ((i * i) % 5)) % words.length]).join(' ');
  const prov = await encodeShare(patch, { prompt: prose(15, 1), refinements: [prose(8, 2), prose(8, 3)], explanation: prose(140, 4) });
  assert.ok(bare.length < 1700, `bare fragment was ${bare.length}`);
  assert.ok(prov.length < 2100, `fragment with provenance was ${prov.length}`);
  assert.deepEqual((await decodeShare(bare) as { patch: PatchJson }).patch, patch);
});

test('a malformed or unknown link is refused with a reason', async () => {
  for (const bad of ['', 'p1.', 'p1.!!!', 'p2.abcd', 'p1.AAAA', 'nonsense']) {
    const r = await decodeShare(bad);
    assert.equal(r.ok, false, bad);
  }
});

test('a link that inflates far beyond a Patch is refused', async () => {
  const big = new Blob([new Uint8Array(5_000_000)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(big).arrayBuffer());
  const data = Buffer.from(bytes).toString('base64url');
  const r = await decodeShare(`p1.${data}`);
  assert.equal(r.ok, false);
});

test('a single-Patch export is bare JSON by default, or Patch with provenance', () => {
  const patch = init();
  assert.deepEqual(JSON.parse(exportPatch(patch)), patch);
  const withProv = JSON.parse(exportPatch(patch, { prompt: 'x', links: { generation: 'g' } }));
  assert.deepEqual(withProv, { patch, provenance: { prompt: 'x' } });
});

test('both export shapes round-trip through import', () => {
  const patch = { ...init(), name: 'Renamed' };
  const a = parseTransfer(exportPatch(patch));
  assert.ok(a.ok && a.kind === 'patch');
  assert.deepEqual(a.patch, patch);
  const b = parseTransfer(exportPatch(patch, { prompt: 'x', explanation: 'y' }));
  assert.ok(b.ok && b.kind === 'patch');
  assert.deepEqual(b.provenance, { prompt: 'x', explanation: 'y' });
});

test('import rejects unknown keys, newer versions and nonsense, with reasons', () => {
  const extra = parseTransfer(JSON.stringify({ ...init(), surprise: 1 }));
  assert.ok(!extra.ok && /unknown key/.test(extra.reason));
  const newer = parseTransfer(JSON.stringify({ ...init(), schemaVersion: definition.schemaVersion + 1 }));
  assert.ok(!newer.ok && /newer version/.test(newer.reason));
  assert.ok(!parseTransfer('{').ok);
  assert.ok(!parseTransfer('[1]').ok);
  assert.ok(!parseTransfer('{"format":"llm-synth-library","version":2,"entries":[]}').ok);
});

test('a Capture\'s provenance travels as text: both parents with their Prompts, and the Morph position', () => {
  const provenance: Provenance = {
    capture: { position: 0.4, parents: [{ name: 'Warm pad', prompt: 'a warm pad' }, { name: 'Bell', refinements: ['brighter'], explanation: 'glassy' }] },
    links: { parents: ['a', 'b'] },
  };
  const parsed = parseTransfer(exportPatch(init(), provenance));
  assert.ok(parsed.ok && parsed.kind === 'patch');
  assert.deepEqual(parsed.provenance, { capture: { position: 0.4, parents: [{ name: 'Warm pad', prompt: 'a warm pad' }, { name: 'Bell', refinements: ['brighter'], explanation: 'glassy' }] } });
});
