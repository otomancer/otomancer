import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, initPatch, patchToLlm } from '@otomancer/schema';
import type { LlmShape } from '@otomancer/schema';
import { createProgressParser } from '../src/llm/parser.ts';
import type { Progress } from '../src/llm/parser.ts';

function sample(shape: LlmShape, pretty: boolean): string {
  const init = initPatch(definition);
  const patch = { ...init, name: 'Glass "pad" \\ \u00e9', macros: init.macros.map((m, i) => ({ ...m, name: `M{${i}}`, targets: i === 0 ? [{ param: 'filter.cutoff', amount: 40 }] : [] })) };
  const llm = patchToLlm(definition, { ...patch, pattern: { ...init.pattern, mode: 'arp', chord: [0, 4, 7] } }, shape, 'A "quoted" [explanation], with { braces }.\n\u2603');
  return JSON.stringify(llm, null, pretty ? 2 : undefined);
}

for (const shape of ['arrays', 'fixed'] as const) {
  for (const pretty of [false, true]) {
    test(`${shape}${pretty ? ' (pretty)' : ''}: engine counts up to 83 and stages come in order, at every chunk size`, () => {
      const text = sample(shape, pretty);
      for (const size of [1, 2, 3, 7, 50, text.length]) {
        const parser = createProgressParser();
        const seen: Progress[] = [];
        for (let i = 0; i < text.length; i += size) seen.push(parser.push(text.slice(i, i + size)));
        let last = 0;
        const stages: string[] = [];
        for (const p of seen) {
          assert.ok(p.engineValues >= last, `monotone at size ${size}`);
          last = p.engineValues;
          if (stages.at(-1) !== p.stage) stages.push(p.stage);
        }
        assert.equal(last, 83);
        if (size < text.length) assert.deepEqual(stages, ['engine', 'macros', 'pattern', 'explanation']);
        assert.equal(parser.text, text);
      }
    });
  }
}

test('the engine counter does not run ahead of the engine: values count when they close', () => {
  const parser = createProgressParser();
  assert.equal(parser.push('{"engine":{"voice":{"mode":"poly","glide":0').engineValues, 1); // 0 is still open: it might be 0.5
  assert.equal(parser.push('.5,').engineValues, 2);
  assert.equal(parser.push('"level":-3}').engineValues, 3);
});

test('a number or literal at the end of a chunk closes only when its delimiter arrives', () => {
  const parser = createProgressParser();
  parser.push('{"engine":{"a":tr');
  assert.equal(parser.progress.engineValues, 0);
  parser.push('ue');
  assert.equal(parser.progress.engineValues, 0);
  parser.push('}');
  assert.equal(parser.progress.engineValues, 1);
});

test('a key is not a value, and strings with escapes and structural characters count once', () => {
  const parser = createProgressParser();
  parser.push('{"engine":{"n":"a\\"b,]}","m":"\\u00');
  assert.equal(parser.progress.engineValues, 1);
  parser.push('e9"}');
  assert.equal(parser.progress.engineValues, 2);
});

test('the progress before any text is the engine stage with no values', () => {
  assert.deepEqual(createProgressParser().progress, { stage: 'engine', engineValues: 0 });
});

test('an image answer starts with imageReading: progress still counts from engine and ends at 83', () => {
  const text = JSON.stringify({ imageReading: 'A "foggy" harbour, {mist} [low].', ...JSON.parse(sample('arrays', false)) });
  for (const size of [1, 5, text.length]) {
    const parser = createProgressParser();
    const first = parser.push(text.slice(0, 40));
    assert.deepEqual(first, { stage: 'engine', engineValues: 0 });
    for (let i = 40; i < text.length; i += size) parser.push(text.slice(i, i + size));
    assert.equal(parser.progress.engineValues, 83);
    assert.equal(parser.progress.stage, 'explanation');
  }
});
