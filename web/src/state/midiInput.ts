// MIDI input (docs/input.md, MIDI): every device and channel arrives merged. Notes and the sustain pedal go through the
// hold state, bend and mod wheel to the engine, CC 120/123 to allNotesOff; a CC bound to a Macro or to the Morph position drives it through
// pickup; everything else is ignored. This module also owns MIDI learn. It works on raw bytes and small function
// dependencies, so it is tested without WebMIDI; `midiAccess.ts` brings the bytes in.
import type { HoldState } from './holdState.ts';
import { MORPH_TARGET, clearBinding, defaultBindings, isReservedCc, learnBinding, targetOfCc } from './midiBindings.ts';
import type { MidiBindings } from './midiBindings.ts';
import { parseMidi } from './midiMessages.ts';
import { createPickup } from './pickup.ts';

/** Something the user should be told: a toast ("CC 16 moved from Macro 1 to Macro 4") or a refusal while learning. */
export type MidiNotice = { readonly kind: 'moved'; readonly cc: number; readonly from: number; readonly to: number } | { readonly kind: 'reserved'; readonly cc: number };

export interface MidiInputState {
  readonly bindings: MidiBindings;
  /** The target armed for learning, or null. */
  readonly learning: number | null;
  /** Counts every incoming message, for the indicator's LED. */
  readonly activity: number;
}

export interface MidiInputDeps {
  readonly hold: HoldState;
  readonly engine: { pitchBend(value: number): void; modWheel(value: number): void };
  /** The Macro positions, 0..1. */
  readonly macros: { get(index: number): number; set(index: number, value: number): void };
  /** The Morph position, 0..1. A CC bound to it is ignored (and never engages Morph) while `engaged()` is false. */
  readonly morph: { engaged(): boolean; get(): number; set(value: number): void };
  readonly bindings: MidiBindings;
  readonly onBindingsChange: (bindings: MidiBindings) => void;
  readonly notify: (notice: MidiNotice) => void;
}

export interface MidiInput {
  readonly state: MidiInputState;
  subscribe(listener: (state: MidiInputState) => void): () => void;
  handle(deviceId: string, data: ArrayLike<number>): void;
  /** Releases the notes that device still holds. */
  deviceDisconnected(deviceId: string): void;
  startLearn(target: number): void;
  cancelLearn(): void;
  clearBinding(target: number): void;
  resetBindings(): void;
  /** Where the controller is for `target`, 0..1, while it has not picked the target up; else null. */
  ghost(target: number, current: number): number | null;
}

export function createMidiInput(deps: MidiInputDeps): MidiInput {
  const { hold, engine, macros } = deps;
  const pickup = createPickup();
  const pedalDevices = new Set<string>(); // devices whose sustain pedal is down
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

  function control(deviceId: string, cc: number, value: number) {
    // While learning, a reserved CC is explained, and its fixed effect (if it has one) still applies.
    if (state.learning !== null && isReservedCc(cc)) deps.notify({ kind: 'reserved', cc });
    if (cc === 1) return engine.modWheel(value / 127);
    if (cc === 64) {
      if (value >= 64) pedalDevices.add(deviceId);
      else pedalDevices.delete(deviceId);
      return hold.pedal(pedalDevices.size > 0);
    }
    if (cc === 120 || cc === 123) return hold.panic(); // allNotesOff only: no Pattern or Latch change
    if (isReservedCc(cc)) return;
    if (state.learning !== null) return learn(state.learning, cc, value);
    const target = targetOfCc(state.bindings, cc);
    if (target === null) return;
    if (target === MORPH_TARGET) {
      // Morph off: nothing moves, but the controller's position is noted so that engaging does not pick it up by accident.
      if (!deps.morph.engaged()) return pickup.seen(target, value / 127);
      const { apply } = pickup.receive(target, value / 127, deps.morph.get());
      if (apply !== null) deps.morph.set(apply);
      return;
    }
    const { apply } = pickup.receive(target, value / 127, macros.get(target));
    if (apply !== null) macros.set(target, apply);
  }

  function learn(target: number, cc: number, value: number) {
    const result = learnBinding(state.bindings, target, cc);
    if ('refused' in result) return;
    if (result.moved) {
      pickup.forget(result.moved.from);
      deps.notify({ kind: 'moved', cc, from: result.moved.from, to: target });
    }
    pickup.forget(target);
    pickup.seen(target, value / 127);
    publish({ learning: null });
    setBindings(result.bindings);
  }

  return {
    get state() {
      return state;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    handle(deviceId, data) {
      publish({ activity: state.activity + 1 });
      const event = parseMidi(data);
      if (!event) return;
      switch (event.type) {
        case 'noteOn':
          return hold.keyDown(`midi:${deviceId}:${event.note}`, event.note, event.velocity);
        case 'noteOff':
          return hold.keyUp(`midi:${deviceId}:${event.note}`);
        case 'pitchBend':
          return engine.pitchBend(event.value);
        case 'cc':
          return control(deviceId, event.cc, event.value);
      }
    },
    deviceDisconnected(deviceId) {
      // A pedal that was down on that device will never come up.
      if (pedalDevices.delete(deviceId)) hold.pedal(pedalDevices.size > 0);
      hold.releaseKind(`midi:${deviceId}`);
    },
    startLearn(target) {
      publish({ learning: target });
    },
    cancelLearn() {
      if (state.learning !== null) publish({ learning: null });
    },
    clearBinding(target) {
      pickup.forget(target);
      setBindings(clearBinding(state.bindings, target));
    },
    resetBindings() {
      for (let i = 0; i < state.bindings.length; i++) pickup.forget(i);
      setBindings(defaultBindings());
    },
    ghost: (target, current) => pickup.ghost(target, current),
  };
}
