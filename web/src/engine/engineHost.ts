import type { PatchJson } from '@otomancer/schema';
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
 * The engine's output as the visualizations read it (docs/architecture.md, Visualizations). The object stays the same
 * across restarts. Each read fills the caller's buffer, or returns false (and leaves it) while there is no engine.
 */
export interface AudioTap {
  /** Samples in a waveform; the spectrum has half as many bins. */
  readonly waveformLength: number;
  /** 0 while there is no engine. */
  readonly sampleRate: number;
  /** The latest `waveformLength` samples, mixed down to mono. */
  waveform(into: Float32Array<ArrayBuffer>): boolean;
  /** The same of one channel (0 left, 1 right), for the level meter. */
  channelWaveform(channel: 0 | 1, into: Float32Array<ArrayBuffer>): boolean;
  /** The magnitude in dB of `waveformLength / 2` bins from 0 Hz to half the sample rate. */
  spectrum(into: Float32Array<ArrayBuffer>): boolean;
}

/**
 * A change made outside the app, reported by the host (docs/adr/0005): in the Plugin, a host preset load, automation
 * or a MIDI CC reaches the instance with no UI. The web host never reports any.
 */
export type OutsideChange =
  /**
   * The current Patch (A) was replaced; the app validates it. `morph`, when the instance says what its Morph is now (the Plugin
   * host loaded a state): `b` is Patch B while Morph is engaged, null when it is not.
   */
  | { readonly kind: 'patch'; readonly patch: PatchJson; readonly morph?: { readonly b: PatchJson | null; readonly position: number } }
  /** A Macro position, 0..1. */
  | { readonly kind: 'macro'; readonly index: number; readonly value: number }
  /** The Morph position, 0..1. */
  | { readonly kind: 'morphPosition'; readonly value: number };

/**
 * The only path from the app to the engine. The web implementation runs the core in an AudioWorklet;
 * a future plugin provides its own.
 */
export interface EngineHost {
  readonly snapshot: EngineSnapshot;
  /** What the engine puts out, for the scope, the spectrum and the level meter. */
  readonly output: AudioTap;
  /** Calls `listener` on every change; returns the unsubscribe function. */
  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void;

  /** Calls `listener` for every change made outside the app; returns the unsubscribe function. */
  onOutsideChange(listener: (change: OutsideChange) => void): () => void;

  /** Compiles the core and sets the engine up. Safe to call more than once. */
  start(): Promise<void>;
  /**
   * Recreates the engine after a failure and starts it again: a new node, the core re-initialized, held notes released.
   * Call it from a user gesture. The status goes through `loading` to `ready`; the caller reloads the Patch then.
   */
  restart(): Promise<void>;
  /** Lets the audio run. Must be called from a user gesture; later calls are cheap. */
  resume(): Promise<void>;

  /**
   * Takes ownership of `patch` (the flat binary Patch): the buffer is transferred and is empty afterwards. `source` is the same
   * Patch as JSON, for a host that keeps it (the Plugin saves it with the project); the web host ignores it.
   */
  loadPatch(slot: PatchSlot, patch: ArrayBuffer, source?: PatchJson): void;
  setParam(id: number, value: number): void;
  /** Only a host that keeps the Patch itself (the Plugin): an edit ended, so it holds `patch` as edited. See `PatchSink.commitEdit`. */
  commitEdit?(blob: ArrayBuffer, patch: PatchJson): void;
  /** Only the Plugin: keeps the window's undo stack, as opaque text, for the next window. */
  saveUndo?(data: string): void;
  /** Only the Plugin: tells the instance which Generation is running (null: none), so a window closed in the middle can show it as interrupted. */
  saveRunning?(data: string | null): void;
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
