// MIDI learn bindings (docs/input.md, Bindings and MIDI learn): one CC per target and one target per CC, keyed by the
// CC number alone. Targets are Macro slots 0..3 and the Morph position (4). An entry is a CC or null.
// Pure functions on immutable arrays.

export type MidiBindings = readonly (number | null)[];
export const MIDI_TARGETS = 5;
/** The target index of the Morph position. */
export const MORPH_TARGET = 4;
const MORPH_DEFAULT_CC = 20;

export const defaultBindings = (): MidiBindings => [16, 17, 18, 19, MORPH_DEFAULT_CC];

/** CC 1 (mod wheel), 64 (sustain pedal) and 120-127 (channel mode) cannot be learned. */
export const isReservedCc = (cc: number): boolean => cc === 1 || cc === 64 || (cc >= 120 && cc <= 127);

export const targetOfCc = (bindings: MidiBindings, cc: number): number | null => {
  const i = bindings.indexOf(cc);
  return i < 0 ? null : i;
};

export type LearnResult =
  /** `moved`: the CC was bound to another target, which is now unbound. */
  | { readonly bindings: MidiBindings; readonly moved: { readonly from: number } | null }
  | { readonly refused: 'reserved' | 'no-target' };

export function learnBinding(bindings: MidiBindings, target: number, cc: number): LearnResult {
  if (!Number.isInteger(target) || target < 0 || target >= MIDI_TARGETS) return { refused: 'no-target' };
  if (isReservedCc(cc)) return { refused: 'reserved' };
  const from = targetOfCc(bindings, cc);
  if (from === target) return { bindings, moved: null };
  const next = bindings.map((b, i) => (i === target ? cc : b === cc ? null : b));
  return { bindings: next, moved: from === null ? null : { from } };
}

export const clearBinding = (bindings: MidiBindings, target: number): MidiBindings => bindings.map((b, i) => (i === target ? null : b));

/** Stored bindings, read back: a wrong shape gives the defaults; entries that are not valid, unique, learnable CCs become unbound. */
export function sanitizeBindings(raw: unknown): MidiBindings {
  if (!Array.isArray(raw)) return defaultBindings();
  const seen = new Set<number>();
  const result = Array.from({ length: MIDI_TARGETS }, (_, i) => {
    const v: unknown = raw[i];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 127 || isReservedCc(v) || seen.has(v)) return null;
    seen.add(v);
    return v;
  });
  // Bindings saved before Morph existed have four entries: the Morph position gets its default CC if it is free.
  if (raw.length === MORPH_TARGET && !seen.has(MORPH_DEFAULT_CC)) result[MORPH_TARGET] = MORPH_DEFAULT_CC;
  return result;
}

/** What a Morph control shows of MIDI: the position's CC, whether it is learning and the pickup ghost; null without WebMIDI. */
export function morphMidi(midi: { readonly bindings: readonly (number | null)[]; readonly learning: number | null; readonly ghosts: readonly (number | null)[] } | null) {
  return midi ? { cc: midi.bindings[MORPH_TARGET] ?? null, learning: midi.learning === MORPH_TARGET, ghost: midi.ghosts[MORPH_TARGET] ?? null } : null;
}
