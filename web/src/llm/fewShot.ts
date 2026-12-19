// TEMPORARY few-shot set. These two examples exist only so the first Generation has something to learn from; ticket 29
// (*Few-shot set*) replaces them with the four curated factory Patches, in both LLM-facing shapes, and removes this
// file. Until then `contractVersion` identifies the prompt together with these examples.
//
// The pairs are rendered from Patches built on Init, in the shape the adapter needs, so they always match the schema.
import { definition, initPatch, patchToLlm } from '@llm-synth/schema';
import type { LlmShape, PatchJson } from '@llm-synth/schema';

export interface FewShotExample {
  /** Marks the example as a stand-in (ticket 29 replaces them). */
  readonly temporary: true;
  readonly prompt: string;
  readonly name: string;
  readonly explanation: string;
  /** Engine parameters that differ from Init, by dotted id. */
  readonly engine: Readonly<Record<string, number | string | boolean>>;
  readonly tempo: number;
  readonly macros: readonly { readonly name: string; readonly targets: readonly (readonly [string, number])[] }[];
  /** `null` is `mode: off`. */
  readonly patternMode: 'arp' | null;
}

export const TEMPORARY_FEW_SHOT: readonly FewShotExample[] = [
  {
    temporary: true,
    prompt: 'a slow, warm pad that breathes, like a sleeping choir',
    name: 'Sleeping Choir',
    explanation:
      'Two soft vocal-like tables are layered and detuned a little, then rounded off with a low filter and a very slow attack, so chords swell in like a held breath. A slow smooth-random LFO nudges the filter and the second table, which makes the sound breathe. Breath opens the filter, Choir hall adds space, Slumber loosens the drift, and Dawn brightens it.',
    engine: {
      'oscA.table': 'choir', 'oscA.position': 40, 'oscA.level': 70, 'oscB.table': 'soft-pad', 'oscB.level': 55, 'oscB.fine': 9,
      'filter.cutoff': 2600, 'filter.resonance': 12, 'ampEnv.attack': 900, 'ampEnv.decay': 600, 'ampEnv.sustain': 85, 'ampEnv.release': 2800,
      'voice.drift': 8, 'lfo2.shape': 'smooth-random', 'lfo2.rate': 0.15,
      'mod[0].source': 'lfo2', 'mod[0].destination': 'filter-cutoff', 'mod[0].amount': 18,
      'mod[1].source': 'lfo2', 'mod[1].destination': 'osc-b-position', 'mod[1].amount': 25,
      'fx.chorus.mix': 35, 'fx.chorus.rate': 0.3, 'fx.reverb.mix': 38, 'fx.reverb.size': 75, 'fx.reverb.decay': 7, 'fx.reverb.damping': 55,
      'fx.delay.mix': 10, 'fx.delay.feedback': 40,
    },
    tempo: 80,
    macros: [
      { name: 'Breath', targets: [['filter.cutoff', 35], ['oscA.position', 25], ['ampEnv.attack', 15]] },
      { name: 'Choir hall', targets: [['fx.reverb.mix', 40], ['fx.reverb.size', 25], ['fx.chorus.mix', 20]] },
      { name: 'Slumber', targets: [['lfo2.rate', 30], ['voice.drift', 40], ['oscB.fine', 30]] },
      { name: 'Dawn', targets: [['oscB.level', 30], ['fx.tone.tilt', 35], ['filter.cutoff', 20]] },
    ],
    patternMode: null,
  },
  {
    temporary: true,
    prompt: 'a plucky acid bass arpeggio, tight and squelchy',
    name: 'Squelch Pluck',
    explanation:
      'A bright sawtooth with a pulse sub-oscillator an octave down runs through a resonant 24 dB filter that a short envelope snaps open on every note, which gives the squelch. The mono voice glides slightly and the arpeggio climbs a root, fifth and octave over two octaves in sixteenths. Squelch works the filter, Bite adds drive, Slide lengthens the glide, and Space adds echo.',
    engine: {
      'voice.mode': 'mono', 'voice.glide': 40, 'oscA.table': 'saw-sync', 'oscA.position': 30, 'oscB.table': 'pulse-width', 'oscB.octave': -1, 'oscB.level': 40,
      'filter.cutoff': 700, 'filter.resonance': 70, 'filter.slope': '24db', 'filter.envAmount': 4, 'filter.keytrack': 40,
      'modEnv.decay': 180, 'modEnv.sustain': 0, 'ampEnv.attack': 1, 'ampEnv.decay': 220, 'ampEnv.sustain': 0, 'ampEnv.release': 120,
      'fx.drive.amount': 35, 'fx.delay.mix': 15, 'fx.delay.sync': true, 'fx.delay.division': '1/8D',
    },
    tempo: 124,
    macros: [
      { name: 'Squelch', targets: [['filter.cutoff', 45], ['filter.resonance', 20], ['filter.envAmount', 20]] },
      { name: 'Bite', targets: [['fx.drive.amount', 50], ['oscA.position', 30], ['oscB.level', 20]] },
      { name: 'Slide', targets: [['voice.glide', 35], ['ampEnv.decay', 25]] },
      { name: 'Space', targets: [['fx.delay.mix', 35], ['fx.reverb.mix', 20], ['fx.delay.feedback', 20]] },
    ],
    patternMode: 'arp',
  },
];

function setPath(root: Record<string, unknown>, id: string, value: unknown): void {
  const keys = id.split('.').flatMap((part) => {
    const m = /^(\w+)\[(\d+)\]$/.exec(part);
    return m ? [m[1]!, Number(m[2])] : [part];
  });
  let node = root as Record<string | number, unknown>;
  keys.slice(0, -1).forEach((k) => (node = node[k] as Record<string | number, unknown>));
  node[keys.at(-1)!] = value;
}

function patchOf(example: FewShotExample): PatchJson {
  const patch = structuredClone(initPatch(definition));
  for (const [id, value] of Object.entries(example.engine)) setPath(patch.engine, id, value);
  patch.name = example.name;
  patch.tempo = example.tempo;
  patch.macros = patch.macros.map((_: unknown, i: number) => ({
    name: example.macros[i]!.name,
    value: 0,
    targets: example.macros[i]!.targets.map(([param, amount]) => ({ param, amount })),
  }));
  if (example.patternMode === 'arp') {
    patch.pattern = { ...patch.pattern, mode: 'arp', root: 36, chord: [0, 7, 12], order: 'up', octaves: 2, division: '1/16', swing: 12, steps: [{ offset: 0, velocity: 100, gate: 55, probability: 100 }] };
  }
  return patch;
}

/** The user message of a few-shot pair is the same template as a real request, in the faithful direction. */
export type UserMessage = (prompt: string) => string;

/** The (Prompt, LLM-facing JSON) pairs for a shape. Fixed order, so the prefix is byte-stable. */
export function fewShotPairs(shape: LlmShape, userMessage: UserMessage = (p) => p): { user: string; assistant: string }[] {
  return TEMPORARY_FEW_SHOT.map((example) => ({
    user: userMessage(example.prompt),
    assistant: JSON.stringify(patchToLlm(definition, patchOf(example), shape, example.explanation)),
  }));
}
