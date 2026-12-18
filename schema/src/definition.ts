import type { ArrayFieldSpec, Definition, EnumSpec, FieldSpec, NumberSpec, ParamSpec } from './types.ts';

const WAVETABLES = [
  'basic-shapes', 'pulse-width', 'saw-sync', 'sine-fold', 'harmonics', 'hollow', 'drawbar', 'vowels',
  'choir', 'soft-pad', 'strings', 'brass', 'reed', 'pluck', 'glass', 'bell',
  'chime', 'metallic', 'fm-1-1', 'fm-1-2', 'fm-1-3', 'fm-feedback', 'phase-distortion', 'resonant-sweep',
  'comb', 'airy', 'sub', 'growl', 'digital', 'noise-band', 'chaos', 'spectral-swell',
] as const;

const DIVISIONS = [
  '1/32', '1/16T', '1/16', '1/16D', '1/8T', '1/8', '1/8D', '1/4T', '1/4', '1/4D', '1/2', '1/1', '2/1', '4/1', '8/1',
] as const;

const LFO_SHAPES = ['sine', 'triangle', 'saw', 'square', 'sample-hold', 'smooth-random'] as const;

const MOD_SOURCES = [
  'none', 'amp-env', 'mod-env', 'lfo1', 'lfo2', 'drift', 'velocity', 'note', 'mod-wheel', 'note-random',
] as const;

const MOD_DESTINATIONS = [
  'none', 'osc-a-pitch', 'osc-b-pitch', 'osc-a-position', 'osc-b-position', 'osc-a-level', 'osc-b-level',
  'noise-level', 'fm', 'filter-cutoff', 'filter-resonance', 'filter-morph', 'pan', 'amp', 'lfo1-rate',
] as const;

const PATTERN_MODES = ['off', 'arp', 'sequence', 'drone'] as const;
const PATTERN_ORDERS = ['up', 'down', 'up-down', 'as-played', 'random'] as const;

const f = (id: string, min: number, max: number, unit: string, curve: 'lin' | 'log' | 'log0', def: number, meaning: string): NumberSpec =>
  ({ id, type: 'float', min, max, unit, curve, default: def, meaning });
const i = (id: string, min: number, max: number, unit: string, curve: 'int', def: number, meaning: string): NumberSpec =>
  ({ id, type: 'int', min, max, unit, curve, default: def, meaning });
const e = (id: string, values: readonly string[], def: string, meaning: string): EnumSpec =>
  ({ id, type: 'enum', values, default: def, meaning });
const b = (id: string, def: boolean, meaning: string): FieldSpec => ({ id, type: 'bool', default: def, meaning });

const MOD_SLOT_COUNT = 6;

const MOD_DESTINATION_FULL_SCALE: Record<string, string> = {
  'none': '—',
  'osc-a-pitch': '±24 st',
  'osc-b-pitch': '±24 st',
  'osc-a-position': '±100 % of the table',
  'osc-b-position': '±100 % of the table',
  'osc-a-level': '±100 %',
  'osc-b-level': '±100 %',
  'noise-level': '±100 %',
  'fm': '±100 % of `oscA.fm` range',
  'filter-cutoff': '±8 oct',
  'filter-resonance': '±100 %',
  'filter-morph': '±100 %',
  'pan': 'full left/right',
  'amp': '±100 % gain (tremolo)',
  'lfo1-rate': '±4 oct (÷16…×16)',
};

const MOD_SLOT_PARAMS: FieldSpec[] = Array.from({ length: MOD_SLOT_COUNT }, (_, slot) => [
  e(`mod[${slot}].source`, MOD_SOURCES, 'none', 'What moves the destination.'),
  e(`mod[${slot}].destination`, MOD_DESTINATIONS, 'none', 'What is moved.'),
  f(`mod[${slot}].amount`, -100, 100, '%', 'lin', 0, "Depth and direction; 100 % = the destination's full scale."),
]).flat();

const PARAM_FIELDS: FieldSpec[] = [
  e('voice.mode', ['poly', 'mono', 'legato'], 'poly', "Polyphonic, monophonic retriggering, or monophonic without retrigger on overlapping notes."),
  f('voice.glide', 0, 2000, 'ms', 'log0', 0, "Portamento time between notes (mono/legato; in poly, slides from the last note played)."),
  f('voice.level', -24, 6, 'dB', 'lin', -14, "Overall Patch loudness before effects."),
  i('voice.bendRange', 0, 24, 'st', 'int', 2, "Pitch-bend range up and down."),
  f('voice.drift', 0, 30, 'ct', 'lin', 3, "Slow random per-voice pitch wander, for analog-like life."),
  f('voice.panSpread', 0, 100, '%', 'lin', 20, "How far successive voices are spread across the stereo field."),
  e('oscA.table', WAVETABLES, 'basic-shapes', "Wavetable the oscillator reads."),
  f('oscA.position', 0, 100, '%', 'lin', 50, "Position within the wavetable (how the table morphs is listed per table)."),
  i('oscA.octave', -3, 3, 'oct', 'int', 0, "Octave offset."),
  i('oscA.semitone', -12, 12, 'st', 'int', 0, "Semitone offset."),
  f('oscA.fine', -50, 50, 'ct', 'lin', 0, "Fine tuning; small opposite offsets on A and B thicken the sound."),
  f('oscA.level', 0, 100, '%', 'lin', 80, "Level into the filter. 0 = off."),
  f('oscA.fm', 0, 100, '%', 'lin', 0, "How strongly Osc B phase-modulates Osc A: bells, metallic and FM tones."),
  e('oscB.table', WAVETABLES, 'basic-shapes', "Wavetable the oscillator reads."),
  f('oscB.position', 0, 100, '%', 'lin', 50, "Position within the wavetable."),
  i('oscB.octave', -3, 3, 'oct', 'int', 0, "Octave offset (−1 gives a sub-oscillator)."),
  i('oscB.semitone', -12, 12, 'st', 'int', 0, "Semitone offset (+7 a fifth, +12 an octave; ratios matter for FM)."),
  f('oscB.fine', -50, 50, 'ct', 'lin', 7, "Fine tuning."),
  f('oscB.level', 0, 100, '%', 'lin', 0, "Level into the filter (Osc B can modulate A with level 0)."),
  f('noise.level', 0, 100, '%', 'lin', 0, "Noise level into the filter."),
  f('noise.color', -100, 100, '%', 'lin', 0, "Spectral tilt: −100 dark/rumbling, 0 white, +100 thin/hissy."),
  f('filter.cutoff', 20, 20000, 'Hz', 'log', 12000, "Cutoff / centre frequency."),
  f('filter.resonance', 0, 100, '%', 'lin', 10, "Emphasis at the cutoff; near 100 it rings."),
  f('filter.morph', 0, 100, '%', 'lin', 0, "Response: 0 low-pass, 50 band-pass, 100 high-pass, continuous in between."),
  e('filter.slope', ['12db', '24db'], '12db', "Gentle or steep filter."),
  f('filter.keytrack', 0, 100, '%', 'lin', 50, "How much cutoff follows the played note (100 = fully)."),
  f('filter.envAmount', -8, 8, 'oct', 'lin', 0, "How far Mod Env moves the cutoff."),
  f('filter.velocity', -4, 4, 'oct', 'lin', 0, "How far note velocity moves the cutoff."),
  f('ampEnv.attack', 0.5, 20000, 'ms', 'log', 5, "Fade-in time."),
  f('ampEnv.decay', 1, 20000, 'ms', 'log', 300, "Time to fall to sustain."),
  f('ampEnv.sustain', 0, 100, '%', 'lin', 80, "Level held while the key is down."),
  f('ampEnv.release', 1, 30000, 'ms', 'log', 300, "Fade-out after key release."),
  f('ampEnv.velocity', 0, 100, '%', 'lin', 50, "How much velocity affects loudness."),
  f('modEnv.attack', 0.5, 20000, 'ms', 'log', 5, "Rise time."),
  f('modEnv.decay', 1, 20000, 'ms', 'log', 500, "Time to fall to sustain."),
  f('modEnv.sustain', 0, 100, '%', 'lin', 0, "Held level."),
  f('modEnv.release', 1, 30000, 'ms', 'log', 500, "Fall time after release."),
  e('lfo1.shape', LFO_SHAPES, 'sine', "Waveform."),
  f('lfo1.rate', 0.01, 50, 'Hz', 'log', 4, "Speed when not synced."),
  b('lfo1.sync', false, "Lock speed to the tempo (uses `division`)."),
  e('lfo1.division', DIVISIONS, '1/4', "Synced speed."),
  b('lfo1.retrigger', true, "Restart the cycle on each note."),
  f('lfo1.fadeIn', 0, 10000, 'ms', 'log0', 0, "Time for the LFO to reach full depth after note-on (delayed vibrato)."),
  e('lfo2.shape', LFO_SHAPES, 'triangle', "Waveform."),
  f('lfo2.rate', 0.01, 50, 'Hz', 'log', 0.1, "Speed when not synced; shared by all voices, for slow coherent movement."),
  b('lfo2.sync', false, "Lock speed to the tempo."),
  e('lfo2.division', DIVISIONS, '4/1', "Synced speed."),
  ...MOD_SLOT_PARAMS,
  f('fx.drive.amount', 0, 100, '%', 'lin', 0, "Saturation of the summed voices."),
  f('fx.drive.mix', 0, 100, '%', 'lin', 100, "Dry/wet."),
  f('fx.chorus.rate', 0.05, 5, 'Hz', 'log', 0.5, "Ensemble movement speed."),
  f('fx.chorus.depth', 0, 100, '%', 'lin', 40, "Ensemble movement depth."),
  f('fx.chorus.mix', 0, 100, '%', 'lin', 0, "Dry/wet; widens and thickens."),
  f('fx.delay.time', 1, 2000, 'ms', 'log', 375, "Echo time when not synced."),
  b('fx.delay.sync', false, "Lock echo time to the tempo."),
  e('fx.delay.division', DIVISIONS.slice(0, DIVISIONS.indexOf('1/2') + 1), '1/8D', "Synced echo time; capped at 2000 ms (the `fx.delay.time` maximum) at slow tempos."),
  f('fx.delay.feedback', 0, 95, '%', 'lin', 35, "Amount of repeats."),
  f('fx.delay.damping', 0, 100, '%', 'lin', 30, "How much each repeat loses brightness."),
  b('fx.delay.pingPong', true, "Alternate repeats left/right."),
  f('fx.delay.mix', 0, 100, '%', 'lin', 0, "Dry/wet."),
  f('fx.reverb.size', 0, 100, '%', 'lin', 50, "Apparent space size."),
  f('fx.reverb.decay', 0.2, 30, 's', 'log', 2.5, "Tail length."),
  f('fx.reverb.damping', 0, 100, '%', 'lin', 40, "High-frequency absorption; higher is darker."),
  f('fx.reverb.preDelay', 0, 250, 'ms', 'log0', 10, "Gap before the tail starts."),
  f('fx.reverb.mix', 0, 100, '%', 'lin', 0, "Dry/wet."),
  f('fx.tone.tilt', -6, 6, 'dB', 'lin', 0, "Final tilt EQ: negative darker, positive brighter."),
];

const params: readonly ParamSpec[] = PARAM_FIELDS.map((p, num) => ({ ...p, num }) as ParamSpec);

const arrayField = (id: string, minLength: number, maxLength: number, meaning: string): ArrayFieldSpec =>
  ({ id, type: 'array', minLength, maxLength, meaning });

export const definition: Definition = {
  schemaVersion: 1,
  enums: {
    wavetables: WAVETABLES,
    divisions: DIVISIONS,
    lfoShapes: LFO_SHAPES,
    modSources: MOD_SOURCES,
    modDestinations: MOD_DESTINATIONS,
    patternModes: PATTERN_MODES,
    patternOrders: PATTERN_ORDERS,
  },
  modSlots: MOD_SLOT_COUNT,
  modDestinationFullScale: MOD_DESTINATION_FULL_SCALE,
  params,
  tempo: f('tempo', 40, 240, 'BPM', 'lin', 120, 'Speed for Patterns, synced LFOs and synced delay.'),
  macros: {
    count: 4,
    maxTargets: 8,
    nameLength: { min: 1, max: 24 },
    value: { min: 0, max: 1 },
    amount: { min: -100, max: 100, unit: '%' },
    target: { paramType: 'float', unique: true },
  },
  pattern: {
    fields: [
      e('pattern.mode', PATTERN_MODES, 'off', 'Arpeggiate the note set, play the step sequence on it, hold it as a drone, or nothing. Choose `off` unless the Prompt implies motion, rhythm or a drone. The LLM-facing schema has no `off`: it uses `pattern: null` instead ([Generation contract](generation-contract.md#llm-facing-shape)).'),
      i('pattern.root', 24, 96, 'MIDI note', 'int', 48, 'Root of the stored chord, used when the Pattern runs with no keys held.'),
      arrayField('pattern.chord', 1, 6, 'Stored chord as intervals above `root`, in play order. Unique values.'),
      e('pattern.order', PATTERN_ORDERS, 'up', 'Arp note order. `as-played` follows key order, or `chord` order for the stored chord.'),
      i('pattern.octaves', 1, 4, 'oct', 'int', 1, 'Octave span the arp climbs through.'),
      e('pattern.division', DIVISIONS.slice(0, DIVISIONS.indexOf('1/1') + 1), '1/16', 'Length of one step.'),
      f('pattern.swing', 0, 100, '%', 'lin', 0, 'Delay of every second step: 0 straight, 100 triplet feel.'),
      arrayField('pattern.steps', 1, 16, 'The steps, in order; the array length is the Pattern length.'),
    ],
    chord: { maxLength: 6, itemMin: 0, itemMax: 24, unit: 'st', default: [0] },
    steps: { maxLength: 16, defaultCount: 1 },
    stepFields: [
      i('steps[k].offset', -24, 24, 'st', 'int', 0, "Transposition of the step's note(s). In `arp` it adds to the arpeggiated note (usually 0)."),
      f('steps[k].velocity', 0, 100, '%', 'lin', 100, "Step velocity; 0 is a rest. Multiplied by the key's velocity (100 % with no key)."),
      f('steps[k].gate', 1, 200, '%', 'lin', 50, "Note length as a share of the step. Above 100 the note ties into the next step (and glides in `legato`)."),
      f('steps[k].probability', 0, 100, '%', 'lin', 100, 'Chance the step plays: the generative element.'),
    ],
  },
};

const byId = new Map(params.map((p) => [p.id, p]));

export function findParam(id: string): ParamSpec {
  const p = byId.get(id);
  if (!p) throw new Error(`unknown parameter id: ${id}`);
  return p;
}
