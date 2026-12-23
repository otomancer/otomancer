import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, llmToPatch, patchToLlm } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { createMockAdapter, streamScript } from '../src/llm/mock.ts';
import { composeRequest, DIRECTIONS } from '../src/llm/compose.ts';
import { runVariation } from '../src/llm/variation.ts';
import { chainAfter, diffPatches, refinementInput } from '../src/llm/refine.ts';
import { GLASS_RAIN } from './support/glassRain.ts';
import { DEFAULT_MODEL } from '../src/providers/models.ts';

const mapped = llmToPatch(definition, JSON.parse(GLASS_RAIN), 'arrays');
assert.ok(mapped.ok);
/** The Patch being refined: Glass Rain with the Macros played to non-zero positions and an arpeggio on. */
const live: PatchJson = {
  ...mapped.patch,
  macros: mapped.patch.macros.map((m, i) => ({ ...m, value: [0.7, 0.2, 0, 1][i]! })),
  pattern: { ...mapped.patch.pattern, mode: 'arp' },
};
const request = composeRequest({ shape: 'arrays', model: DEFAULT_MODEL.openai, prompt: 'darker', direction: DIRECTIONS[0]!, refinement: refinementInput({ entryId: 'e1', name: 'Glass Rain', patch: live, provenance: {} }) });
const signal = () => new AbortController().signal;

/** What a model would answer: the Patch in the LLM shape with the two declarations first. */
function answer(change: (llm: Record<string, any>) => void, declared = { changesMacros: false, changesPattern: false }) { // eslint-disable-line @typescript-eslint/no-explicit-any
  const llm = patchToLlm(definition, live, 'arrays', 'Darker now.') as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  change(llm);
  return JSON.stringify({ ...declared, ...llm });
}
const run = (json: string) => runVariation({ adapter: createMockAdapter([streamScript(json)]), request, signal: signal(), refinement: { base: refinementInput({ entryId: 'e1', name: 'Glass Rain', patch: live, provenance: {} }).patch } });

test('a Refinement keeps the live Macro positions, whatever the answer says', async () => {
  const r = await run(answer((llm) => (llm.engine.filter.cutoff = 800)));
  assert.ok(r.ok);
  assert.equal(r.patch.engine.filter.cutoff, 800);
  assert.deepEqual(r.patch.macros.map((m) => m.value), [0.7, 0.2, 0, 1]);
  assert.equal(r.changesMacros, false);
  assert.equal(r.changesPattern, false);
  assert.deepEqual(r.report, []);
});

test('Macro and Pattern changes that were not declared are restored and noted in the report', async () => {
  const r = await run(
    answer((llm) => {
      llm.macros[0].name = 'Something else';
      llm.macros[2].targets = [];
      llm.pattern = null;
    }),
  );
  assert.ok(r.ok);
  assert.deepEqual(r.patch.macros.map((m) => m.name), live.macros.map((m) => m.name));
  assert.deepEqual(r.patch.macros[2]!.targets, live.macros[2]!.targets);
  assert.equal(r.patch.pattern.mode, 'arp');
  assert.deepEqual(r.report.map((c) => [c.kind, c.path]), [['restored', 'macros'], ['restored', 'pattern']]);
});

test('declared Macro and Pattern changes are kept, and nothing is restored', async () => {
  const r = await run(
    answer(
      (llm) => {
        llm.macros[0].name = 'Something else';
        llm.pattern = null;
      },
      { changesMacros: true, changesPattern: true },
    ),
  );
  assert.ok(r.ok);
  assert.equal(r.patch.macros[0]!.name, 'Something else');
  assert.equal(r.patch.pattern.mode, 'off');
  assert.deepEqual(r.report, []);
  assert.equal(r.changesMacros, true);
});

test('an undeclared Pattern left as it was is not a restore; an off Pattern stays off without a note', async () => {
  const same = await run(answer(() => {}));
  assert.ok(same.ok);
  assert.deepEqual(same.report, []);
  const off = { ...live, pattern: { ...live.pattern, mode: 'off' as const, root: 50 } };
  const llm = { changesMacros: false, changesPattern: false, ...patchToLlm(definition, off, 'arrays', 'x') };
  const r = await runVariation({ adapter: createMockAdapter([streamScript(JSON.stringify(llm))]), request, signal: signal(), refinement: { base: off } });
  assert.ok(r.ok);
  assert.deepEqual(r.report, []);
  assert.equal(r.patch.pattern.root, 50);
});

test('an answer without the declarations is an invalid Refinement answer', async () => {
  const plain = JSON.stringify(patchToLlm(definition, live, 'arrays', 'x'));
  const r = await run(plain);
  assert.equal(r.ok, false);
});

test('the chain is sent only when the Provenance has a Prompt; a Capture-like Provenance sends none', () => {
  const withPrompt = refinementInput({ entryId: 'e', name: 'N', patch: live, provenance: { prompt: 'glassy rain', refinements: ['slower'] } });
  assert.deepEqual(withPrompt.chain, { prompt: 'glassy rain', refinements: ['slower'] });
  const capture = refinementInput({ entryId: 'e', name: 'N', patch: live, provenance: { capture: { position: 0.5, parents: [{ name: 'A', prompt: 'p' }] } } });
  assert.equal(capture.chain, undefined);
  assert.equal(refinementInput({ entryId: null, name: 'N', patch: live, provenance: {} }).chain, undefined);
});

test('the Patch is sent under the label name and, for a factory Patch, the Macro names the user sees', () => {
  const sent = refinementInput({ entryId: 'factory:x', name: 'Pioggia di vetro', patch: live, provenance: {}, macroNames: ['Luccichio', '', 'Disgelo', 'Quiete'] });
  assert.equal(sent.patch.name, 'Pioggia di vetro');
  assert.deepEqual(sent.patch.macros.map((m) => m.name), ['Luccichio', live.macros[1]!.name, 'Disgelo', 'Quiete']);
  assert.equal(live.name, 'Glass Rain', 'the live Patch is not touched');
});

test('the chain of the result is the Prompt and every instruction so far; with no Prompt, only the instructions', () => {
  assert.deepEqual(chainAfter({ entryId: 'e', name: 'N', patch: live, provenance: { prompt: 'rain', refinements: ['a'] } }, 'b'), { prompt: 'rain', refinements: ['a', 'b'] });
  assert.deepEqual(chainAfter({ entryId: 'e', name: 'N', patch: live, provenance: {} }, 'b'), { refinements: ['b'] });
});

test('the changes are the parameters that differ, before and after, plus whether Macros or the Pattern changed', () => {
  const after: PatchJson = { ...live, tempo: 99, engine: { ...live.engine, filter: { ...live.engine.filter, cutoff: 123 } }, macros: live.macros.map((m, i) => (i === 0 ? { ...m, value: 0.1, name: 'X' } : m)) };
  const c = diffPatches(definition, live, after);
  assert.deepEqual(c.params.map((p) => p.id), ['tempo', 'filter.cutoff']);
  assert.deepEqual(c.params[1], { id: 'filter.cutoff', before: live.engine.filter.cutoff, after: 123 });
  assert.equal(c.macros, true);
  assert.equal(c.pattern, false);
  assert.deepEqual(diffPatches(definition, live, { ...live, macros: live.macros.map((m) => ({ ...m, value: 0.9 })) }), { params: [], macros: false, pattern: false });
});

test('an image-only sound sends its Image reading and the earlier instructions; with a Prompt too, both', () => {
  const only = refinementInput({ entryId: 'e', name: 'N', patch: live, provenance: { imageReading: 'a rainy window', refinements: ['slower'] } });
  assert.deepEqual(only.chain, { imageReading: 'a rainy window', refinements: ['slower'] });
  const both = refinementInput({ entryId: 'e', name: 'N', patch: live, provenance: { prompt: 'glassy', imageReading: 'a rainy window', refinements: [] } });
  assert.deepEqual(both.chain, { prompt: 'glassy', imageReading: 'a rainy window', refinements: [] });
  assert.equal(refinementInput({ entryId: 'e', name: 'N', patch: live, provenance: { imageReading: '' } }).chain, undefined);
});

test('the chain of a Refinement of an image-only sound keeps its instructions', () => {
  assert.deepEqual(chainAfter({ entryId: 'e', name: 'N', patch: live, provenance: { imageReading: 'r', refinements: ['a'] } }, 'b'), { refinements: ['a', 'b'] });
});

test('the Refinement message carries the Image reading and no image', async () => {
  const { refinementMessage } = await import('../src/llm/compose.ts');
  const msg = refinementMessage('darker', DIRECTIONS[0]!, { patch: live, name: 'N', chain: { imageReading: 'a rainy window', refinements: ['slower'] } }, 'arrays');
  assert.match(msg, /Image reading: a rainy window\nEarlier instructions, oldest first:\n1\. slower\nCurrent Patch:/);
  assert.doesNotMatch(msg, /Original Prompt/);
  const both = refinementMessage('darker', DIRECTIONS[0]!, { patch: live, name: 'N', chain: { prompt: 'p', imageReading: 'r', refinements: [] } }, 'arrays');
  assert.match(both, /Original Prompt: p\nImage reading: r\nCurrent Patch:/);
});
