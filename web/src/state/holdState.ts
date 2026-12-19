// Holding notes (docs/input.md, Holding notes): a note is held by the keys that are physically down and by the sustain
// pedal. It is released only when none of them holds it. Latch is the third holder; the core owns it (it holds the Note
// set, which arp and sequence need), so a release sent from here is what the core's Latch then keeps.
//
// A key is identified by its source, `<kind>:<id>` ("computer:KeyZ", "pointer:3", "midi:<device>:<note>"), so that
// focus loss can release the keys of the computer keyboard alone.

export interface NoteSink {
  noteOn(note: number, velocity: number): void;
  noteOff(note: number): void;
  allNotesOff(): void;
}

export interface HoldState {
  keyDown(source: string, note: number, velocity: number): void;
  keyUp(source: string): void;
  /** Releases every key of one kind ("computer"): their key up will never arrive. The pedal still holds its notes. */
  releaseKind(kind: string): void;
  /** The sustain pedal (CC 64, from ticket 15's MIDI input). */
  pedal(down: boolean): void;
  /** `allNotesOff`, and every key and sustained note is forgotten. */
  panic(): void;
  /** Forgets everything without telling the engine, which was restarted and holds nothing. */
  reset(): void;
  /** The notes a key is holding now. */
  heldNotes(): ReadonlySet<number>;
}

export function createHoldState(sink: NoteSink): HoldState {
  const keys = new Map<string, number>(); // source -> note
  const sustained = new Set<number>();
  let pedalDown = false;

  const keyHolds = (note: number) => {
    for (const n of keys.values()) if (n === note) return true;
    return false;
  };
  const release = (note: number) => {
    if (keyHolds(note)) return;
    if (pedalDown) sustained.add(note);
    else sink.noteOff(note);
  };

  const state: HoldState = {
    keyDown(source, note, velocity) {
      if (keys.has(source)) state.keyUp(source);
      const alreadyKeyHeld = keyHolds(note);
      keys.set(source, note);
      sustained.delete(note);
      if (!alreadyKeyHeld) sink.noteOn(note, velocity);
    },
    keyUp(source) {
      const note = keys.get(source);
      if (note === undefined) return;
      keys.delete(source);
      release(note);
    },
    releaseKind(kind) {
      for (const source of [...keys.keys()]) if (source.startsWith(`${kind}:`)) state.keyUp(source);
    },
    pedal(down) {
      if (down === pedalDown) return;
      pedalDown = down;
      if (down) return;
      const notes = [...sustained];
      sustained.clear();
      for (const note of notes) if (!keyHolds(note)) sink.noteOff(note);
    },
    panic() {
      keys.clear();
      sustained.clear();
      sink.allNotesOff();
    },
    reset() {
      keys.clear();
      sustained.clear();
    },
    heldNotes: () => new Set(keys.values()),
  };
  return state;
}
