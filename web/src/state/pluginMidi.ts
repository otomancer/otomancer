// MIDI learn in the Plugin ([Plugin MIDI and settings](../../../docs/plugin-midi.md)). The controller is heard by the native side,
// which applies the bindings with pickup whether or not a window is open; this is the window's part: it arms learn there, turns the
// CC that arrives into a binding (one to one, as the web app's `createMidiInput` does) and saves the bindings in the settings file,
// where every instance picks them up. The window never sees the controller's position, so it shows no pickup ghost.
import { MIDI_TARGETS, clearBinding, defaultBindings, isReservedCc, learnBinding } from './midiBindings.ts';
import type { MidiBindings } from './midiBindings.ts';
import type { MidiInput, MidiInputState, MidiNotice } from './midiInput.ts';

export interface PluginMidiDeps {
  readonly bindings: MidiBindings;
  /** Arms (or, with null, cancels) learn on the native side. */
  readonly arm: (target: number | null) => void;
  readonly onBindingsChange: (bindings: MidiBindings) => void;
  readonly notify: (notice: MidiNotice) => void;
}

export interface PluginMidi extends MidiInput {
  /** The CC the native side heard while learn was armed. */
  learned(target: number, cc: number, reserved: boolean): void;
  /** Bindings another instance saved: shown, and not written back. */
  adopt(bindings: MidiBindings): void;
}

export function createPluginMidi(deps: PluginMidiDeps): PluginMidi {
  const listeners = new Set<(s: MidiInputState) => void>();
  let state: MidiInputState = { bindings: deps.bindings, learning: null, activity: 0 };
  const publish = (next: Partial<MidiInputState>) => {
    state = { ...state, ...next };
    for (const l of listeners) l(state);
  };
  const setBindings = (bindings: MidiBindings) => {
    publish({ bindings });
    deps.onBindingsChange(bindings);
  };
  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // The notes, pedal and wheel of a controller reach the instance through the Plugin host, not through this window.
    handle() {},
    deviceDisconnected() {},
    startLearn(target) {
      if (target < 0 || target >= MIDI_TARGETS) return;
      publish({ learning: target });
      deps.arm(target);
    },
    cancelLearn() {
      if (state.learning === null) return;
      publish({ learning: null });
      deps.arm(null);
    },
    learned(target, cc, reserved) {
      if (state.learning !== target) return; // cancelled meanwhile
      if (reserved || isReservedCc(cc)) return deps.notify({ kind: 'reserved', cc });
      const result = learnBinding(state.bindings, target, cc);
      if ('refused' in result) return;
      if (result.moved) deps.notify({ kind: 'moved', cc, from: result.moved.from, to: target });
      publish({ learning: null });
      setBindings(result.bindings);
    },
    clearBinding(target) {
      setBindings(clearBinding(state.bindings, target));
    },
    resetBindings() {
      setBindings(defaultBindings());
    },
    adopt(bindings) {
      publish({ bindings });
    },
    ghost: () => null,
  };
}
