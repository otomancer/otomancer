// The two baselines model outputs are listened against (docs/testing.md, Baselines): the nearest factory Patch for a
// new Prompt, and a small keyword rule table for a Refinement. Evaluation only.
import { definition, findParam } from '@llm-synth/schema';
import type { PatchJson } from '@llm-synth/schema';
import type { FactoryEntry } from '../../web/src/factory/factory.ts';
import { normalizeValue, paramValue, withParam } from '../../web/src/state/params.ts';
import type { Embedder } from './embed.ts';

/** The decided factory set has 24 slots with a curated Prompt. With fewer, "nearest" says little: no verdict. */
export const MIN_BASELINE_PATCHES = 24;

export const noVerdict = (candidates: number): string =>
  `no baseline verdict: ${candidates} factory Patch${candidates === 1 ? '' : 'es'} with a curated Prompt, ${MIN_BASELINE_PATCHES} needed`;

export const curated = (entries: readonly FactoryEntry[]): (FactoryEntry & { readonly prompt: string })[] =>
  entries.filter((e): e is FactoryEntry & { readonly prompt: string } => !!e.prompt);

export interface Neighbour {
  readonly entry: FactoryEntry;
  readonly similarity: number;
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (const [i, x] of a.entries()) {
    ab += x * b[i]!;
    aa += x * x;
    bb += b[i]! * b[i]!;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
}

/** For each Prompt, the factory Patch whose curated Prompt is nearest by embedding; empty when none has one. */
export async function nearestNeighbour(prompts: readonly { id: string; text: string }[], entries: readonly FactoryEntry[], embed: Embedder): Promise<Map<string, Neighbour>> {
  const candidates = curated(entries);
  if (candidates.length === 0 || prompts.length === 0) return new Map();
  const vectors = await embed([...candidates.map((c) => c.prompt), ...prompts.map((p) => p.text)]);
  return new Map(
    prompts.map((p, i) => {
      const vector = vectors[candidates.length + i]!;
      const ranked = candidates.map((entry, j) => ({ entry, similarity: cosine(vector, vectors[j]!) }));
      return [p.id, ranked.reduce((best, n) => (n.similarity > best.similarity ? n : best))] as const;
    }),
  );
}

type Change = (patch: PatchJson) => PatchJson;

/** One Engine parameter changed from its current value, held inside its range. */
const set =
  (id: string, to: (value: number) => number): Change =>
  (patch) =>
    withParam(patch, id, normalizeValue(findParam(id), to(paramValue(patch, id) as number))!);

const tempo =
  (factor: number): Change =>
  (patch) => ({ ...patch, tempo: Math.min(definition.tempo.max, Math.max(definition.tempo.min, Math.round(patch.tempo * factor))) });

/** The Pattern's step length, `by` places along the division list (negative: shorter steps). */
const steps =
  (by: number): Change =>
  (patch) => {
    if (patch.pattern.mode === 'off') return patch;
    const divisions: readonly string[] = (definition.pattern.fields.find((f) => f.id === 'pattern.division') as { values: readonly string[] }).values;
    // Straight values only: a triplet or dotted step would change the feel, not the speed.
    const straight = divisions.filter((d) => !/[TD]$/.test(d));
    const at = straight.indexOf(patch.pattern.division);
    if (at < 0) return patch;
    return { ...patch, pattern: { ...patch.pattern, division: straight[Math.min(straight.length - 1, Math.max(0, at + by))] } };
  };

/** An LFO on the filter, in the first free mod slot. */
const wobble: Change = (patch) => {
  const slot = (patch.engine.mod as { source: string; destination: string }[]).findIndex((m) => m.source === 'none' || m.destination === 'none');
  if (slot < 0) return patch;
  return withParam(withParam(withParam(patch, `mod[${slot}].source`, 'lfo1'), `mod[${slot}].destination`, 'filter-cutoff'), `mod[${slot}].amount`, 12);
};

export const KEYWORD_RULES: readonly { readonly name: string; readonly words: RegExp; readonly changes: readonly Change[] }[] = [
  { name: 'darker', words: /\b(darker|duller|warmer|mellower)\b/i, changes: [set('filter.cutoff', (v) => v / 2), set('fx.tone.tilt', (v) => v - 2)] },
  { name: 'brighter', words: /\b(brighter|sharper|clearer)\b/i, changes: [set('filter.cutoff', (v) => v * 2), set('fx.tone.tilt', (v) => v + 2)] },
  { name: 'bite', words: /\b(bite|grit|edge|aggressive|dirtier)\b/i, changes: [set('filter.resonance', (v) => v + 15), set('fx.drive.amount', (v) => v + 20)] },
  { name: 'movement', words: /\b(movement|motion|moving|static|alive|evolving)\b/i, changes: [wobble, set('fx.chorus.depth', (v) => v + 20), set('fx.chorus.mix', (v) => v + 30)] },
  { name: 'faster', words: /\b(faster|quicker)\b/i, changes: [tempo(1.25), set('lfo1.rate', (v) => v * 1.5)] },
  { name: 'slower', words: /\b(slower|calmer)\b/i, changes: [tempo(0.8), set('lfo1.rate', (v) => v / 1.5)] },
  { name: 'busier', words: /\b(busier|denser)\b/i, changes: [steps(-1)] },
  { name: 'space', words: /\b(space|spacious|reverb|hall|cathedral|cavern|huge)\b/i, changes: [set('fx.reverb.mix', (v) => Math.max(v, 45)), set('fx.reverb.size', (v) => Math.max(v, 90)), set('fx.reverb.decay', (v) => v * 3)] },
  { name: 'drier', words: /\b(drier|dryer|closer)\b/i, changes: [set('fx.reverb.mix', (v) => v / 3), set('fx.delay.mix', (v) => v / 3)] },
  { name: 'softer', words: /\b(softer|gentler|smoother)\b/i, changes: [set('ampEnv.attack', (v) => v * 4), set('filter.resonance', (v) => v - 10)] },
];

/** Every rule whose words the instruction has, applied to the starting Patch in table order. */
export function keywordRefine(start: PatchJson, instruction: string): { patch: PatchJson; rules: string[] } {
  const matched = KEYWORD_RULES.filter((r) => r.words.test(instruction));
  return { patch: matched.flatMap((r) => r.changes).reduce((patch, change) => change(patch), start), rules: matched.map((r) => r.name) };
}
