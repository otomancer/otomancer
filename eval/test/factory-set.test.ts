// The factory set's slot table and the 20 batch Prompts (docs/factory-patches.md, The set, Writing rules).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadFactorySet } from '../src/factorySet.ts';
import { loadPromptSet } from '../src/promptSet.ts';

const set = loadFactorySet();
const batch = set.slots.filter((s) => !s.fewShot);
const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

// The table of docs/factory-patches.md, written out by hand: the binding briefs and the Pattern column.
const TABLE: [number, string, string | null][] = [
  [1, 'slow, shimmering glacier pad', null], [2, 'evolving wavetable texture', null], [3, 'warm analog string pad', null],
  [4, 'dark cathedral drone', 'drone'], [5, 'breathing wind-and-noise texture', null], [6, 'glassy FM pad with bell overtones', null],
  [7, 'alien landscape, slow LFOs', null], [8, 'vocal pad, filter moving between vowels', null], [9, 'cloud of delay and reverb', 'drone'],
  [10, 'fat, rubbery, funky bass', null], [11, 'aggressive sync lead', null], [12, 'deep sub bass', null], [13, 'acid bass sequence', 'sequence'],
  [14, 'mono lead with glide (`legato`)', null], [15, 'glassy pluck', null], [16, 'wooden kalimba arpeggio', 'arp'], [17, 'FM bell', null],
  [18, 'percussive sequence of clicks and wood', 'sequence'], [19, 'harp arpeggio', 'arp'], [20, 'broken radio searching for a station', null],
  [21, 'riser / sweep', null], [22, 'underwater bubbles, steps with probability', 'sequence'], [23, 'sci-fi alarm', null], [24, 'distant rain and thunder', 'drone'],
];

test('24 slots, numbered, with the briefs and Patterns of the table', () => {
  assert.deepEqual(set.slots.map((s) => [s.slot, s.brief, s.pattern]), TABLE);
  assert.equal(set.slots.filter((s) => s.pattern !== null).length, 8, '8 slots have a Pattern');
});

test('the 4 few-shot slots are the starred ones, with the slugs of content/few-shot.json', () => {
  const list = JSON.parse(readFileSync(new URL('../../content/few-shot.json', import.meta.url), 'utf8')) as string[];
  assert.deepEqual(set.slots.filter((s) => s.fewShot).map((s) => [s.slot, s.slug]), [[1, list[0]], [10, list[1]], [16, list[2]], [20, list[3]]]);
  assert.ok(set.slots.filter((s) => s.fewShot).every((s) => s.prompt === undefined), 'their Prompts live in the few-shot Patches, once');
});

test('20 batch Prompts of 5-15 words, unique, with ids that are file names', () => {
  assert.equal(batch.length, 20);
  for (const s of batch) {
    const n = words(s.prompt!).length;
    assert.ok(n >= 5 && n <= 15, `slot ${s.slot} has ${n} words`);
    assert.match(`slot-${String(s.slot).padStart(2, '0')}`, /^[a-z0-9-]+$/);
  }
  assert.equal(new Set(batch.map((s) => s.prompt!.toLowerCase())).size, 20);
});

test('no parameter names and no synthesis jargon in a Prompt', () => {
  const banned = /\b(lfo|lfos|fm|wavetable|oscillators?|osc|cutoff|resonance|adsr|envelopes?|filters?|sync|legato|glide|arp|arpeggio|sequence|sequencer|pattern|macro|macros|detune|detuned|reverb|delay|vco|vcf|hz|db|lufs|voice|level|tempo|bpm|polyphonic|monophonic|mono|subtractive|additive)\b/i;
  for (const s of batch) assert.doesNotMatch(s.prompt!, banned, `slot ${s.slot}: ${s.prompt}`);
});

test('no overlap with the few-shot or the evaluation Prompts', () => {
  const norm = (t: string) => words(t).join(' ');
  const jaccard = (a: string, b: string) => {
    const x = new Set(words(a));
    const y = new Set(words(b));
    return [...x].filter((w) => y.has(w)).length / new Set([...x, ...y]).size;
  };
  const fewShot = ['glacier at dawn — slow, shimmering, endless', 'fat rubbery bass that bounces, funky and round', 'wooden kalimba notes rippling up and down like water drops', 'a broken radio hunting for a station in the middle of a storm'];
  const others = [...fewShot, ...loadPromptSet().prompts.map((p) => p.text)];
  for (const s of batch) {
    for (const other of others) {
      assert.notEqual(norm(s.prompt!), norm(other), `slot ${s.slot}`);
      assert.ok(jaccard(s.prompt!, other) < 0.5, `slot ${s.slot} is too close to "${other}"`);
    }
  }
});

test('the batch as a Prompt set: one Prompt per batch slot, ids slot-NN, version of the file', () => {
  const prompts = set.batchPromptSet();
  assert.equal(prompts.promptSetVersion, set.setVersion);
  assert.deepEqual(prompts.prompts.map((p) => p.id), batch.map((s) => `slot-${String(s.slot).padStart(2, '0')}`));
  assert.ok(prompts.prompts.every((p) => p.language === 'en' && p.category === 'english'));
});
