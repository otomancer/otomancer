import type { CaptureResult, PatchSlot, PatternStatus } from './protocol.ts';

/** `idle`: not started. `loading`: the worklet is being set up. `ready`: the core answered. `failed`: it did not. */
export type EngineStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface EngineSnapshot {
  readonly status: EngineStatus;
  readonly activeVoices: number;
  /** Largest output sample since the previous status message: a read-only sign that the engine is sounding. */
  readonly peak: number;
  /** Effective (pre-modulation) value of every Engine parameter, by numeric id, from the core's status messages. Empty until the first one. */
  readonly effective: readonly number[];
  /** The Pattern's state in the core: running, Play pressed, current step. */
  readonly pattern: PatternStatus;
  readonly error?: string;
}

/**
 * The only path from the app to the engine. The web implementation runs the core in an AudioWorklet;
 * a future plugin provides its own.
 */
export interface EngineHost {
  readonly snapshot: EngineSnapshot;
  /** Calls `listener` on every change; returns the unsubscribe function. */
  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void;

  /** Compiles the core and sets the engine up. Safe to call more than once. */
  start(): Promise<void>;
  /**
   * Recreates the engine after a failure and starts it again: a new node, the core re-initialized, held notes released.
   * Call it from a user gesture. The status goes through `loading` to `ready`; the caller reloads the Patch then.
   */
  restart(): Promise<void>;
  /** Lets the audio run. Must be called from a user gesture; later calls are cheap. */
  resume(): Promise<void>;

  /** Takes ownership of `patch` (the flat binary Patch): the buffer is transferred and is empty afterwards. */
  loadPatch(slot: PatchSlot, patch: ArrayBuffer): void;
  setParam(id: number, value: number): void;
  /** A Macro position, 0..1 (a performance control; the core smooths it). */
  setMacro(index: number, value: number): void;
  noteOn(note: number, velocity: number): void;
  noteOff(note: number): void;
  allNotesOff(): void;
  /** Pattern Play (true) / Stop (false). Stop releases the notes. */
  transport(play: boolean): void;
  /** Latch on or off (runtime state, not in the Patch). */
  setLatch(on: boolean): void;
  /** The user's tempo override (tempo lock); 0 clears it. */
  setTempoOverride(bpm: number): void;
  /** Pitch bend, -1..+1 (MIDI); the range in semitones is the Patch's `voice.bendRange`. */
  pitchBend(value: number): void;
  /** Mod wheel (MIDI CC 1), 0..1. */
  modWheel(value: number): void;

  /** Morph: blends slot A with slot B (loaded with `loadPatch(1, ...)`) from position 0. */
  morphEngage(): void;
  /** The Morph position, 0..1 (a performance control; the core smooths it). */
  morphPosition(value: number): void;
  /** Back to slot A. */
  morphLeave(): void;
  /** Freezes the blend at the current position. Only while Morph is engaged; rejects if the engine fails first. */
  capture(): Promise<CaptureResult>;
}
