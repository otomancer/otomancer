// The computer keyboard as an instrument (docs/input.md, Note keys): the classic two-row tracker layout, matched by
// `KeyboardEvent.code` (the physical position), so it is the same on every national layout.

export const MIN_OCTAVE = -4;
export const MAX_OCTAVE = 4;
const DEFAULT_LOWER = 48; // C3
const DEFAULT_UPPER = 60; // C4

const LOWER = ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash'];
const UPPER = ['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI', 'Digit9', 'KeyO', 'Digit0', 'KeyP', 'BracketLeft', 'Equal', 'BracketRight'];

/** Each note key's note at octave offset 0. Lower row C3..E4, upper row C4..G5. */
export const NOTE_CODES: Readonly<Record<string, number>> = Object.fromEntries([
  ...LOWER.map((code, i) => [code, DEFAULT_LOWER + i] as const),
  ...UPPER.map((code, i) => [code, DEFAULT_UPPER + i] as const),
]);

export const clampOctave = (octave: number): number => Math.min(MAX_OCTAVE, Math.max(MIN_OCTAVE, Math.round(octave)));

/** The MIDI note a key plays at `octave`, or null if the key is not a note key. */
export function noteForCode(code: string, octave: number): number | null {
  const base = NOTE_CODES[code];
  return base === undefined ? null : base + 12 * clampOctave(octave);
}

/** The key codes that play `note` at `octave`, lower row first (the rows overlap between C4 and E4). */
export function codesForNote(note: number, octave: number): string[] {
  return [...LOWER, ...UPPER].filter((code) => noteForCode(code, octave) === note);
}

export const LOWER_ROW: readonly string[] = LOWER;
export const UPPER_ROW: readonly string[] = UPPER;
