// Computer-keyboard and on-screen-keyboard settings that the two share (docs/input.md, Settings added): the octave
// offset, the fixed velocity and whether key labels show. Each change is saved through `onChange`.
import { clampOctave } from './keyMap.ts';

export interface KeyboardInputState {
  /** −4..+4 relative to the default (C4 = MIDI 60). */
  readonly octave: number;
  /** The velocity of computer-keyboard notes, 1..127. */
  readonly velocity: number;
  /** Whether on-screen keys show the computer key that plays them. */
  readonly keyLabels: boolean;
}

export interface KeyboardInput {
  readonly state: KeyboardInputState;
  subscribe(listener: (state: KeyboardInputState) => void): () => void;
  setOctave(octave: number): void;
  shiftOctave(delta: number): void;
  setVelocity(velocity: number): void;
  setKeyLabels(on: boolean): void;
}

export interface KeyboardInputOptions {
  readonly initial?: Partial<KeyboardInputState>;
  readonly onChange?: (changes: Partial<KeyboardInputState>) => void;
}

export function createKeyboardInput(options: KeyboardInputOptions): KeyboardInput {
  const defined = Object.fromEntries(Object.entries(options.initial ?? {}).filter(([, v]) => v !== undefined));
  let state: KeyboardInputState = { octave: 0, velocity: 100, keyLabels: true, ...defined };
  const listeners = new Set<(state: KeyboardInputState) => void>();
  const change = (changes: Partial<KeyboardInputState>) => {
    const next = { ...state, ...changes };
    if (next.octave === state.octave && next.velocity === state.velocity && next.keyLabels === state.keyLabels) return;
    state = next;
    options.onChange?.(changes);
    for (const l of listeners) l(state);
  };
  const input: KeyboardInput = {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setOctave(octave) {
      if (Number.isFinite(octave)) change({ octave: clampOctave(octave) });
    },
    shiftOctave: (delta) => input.setOctave(state.octave + delta),
    setVelocity(velocity) {
      if (Number.isFinite(velocity)) change({ velocity: Math.min(127, Math.max(1, Math.round(velocity))) });
    },
    setKeyLabels: (on) => change({ keyLabels: on }),
  };
  return input;
}
