import { definition } from '@otomancer/schema';
import type { PatchJson } from '@otomancer/schema';
import { validatePatch } from '../validation/validate.ts';
import type { AudioTap, EngineHost, EngineSnapshot, OutsideChange } from './engineHost.ts';
import { noPattern } from './protocol.ts';
import type { CaptureResult, PatchSlot } from './protocol.ts';
import type { InstanceMessage, InstanceMorph, PluginBridge } from './pluginBridge.ts';

/** What the instance says when the window opens. */
export interface InstanceState {
  readonly json: string | null;
  readonly macros: readonly number[];
  readonly morphPosition: number;
  /** The Morph the instance holds: engaged or not, and its Patch B as saved (null when it has none). */
  readonly morph: InstanceMorph;
  /** The undo stack the last window left, as the text it made; null for a new instance. */
  readonly undo: string | null;
  /** The Generation the last window was running when it closed (a note from `saveRunning`), told once; null when there was none. */
  readonly interrupted: string | null;
}

/** Asks the instance for its state (the window just opened) and resolves with the answer. */
export function fetchInstanceState(bridge: PluginBridge): Promise<InstanceState> {
  return new Promise((resolve) => {
    const off = bridge.onMessage((m) => {
      if (m.t !== 'state') return;
      off();
      resolve({ json: m.json, macros: m.macros, morphPosition: m.morphPosition, undo: m.undo ?? null, interrupted: m.interrupted ?? null, morph: m.morph ?? { engaged: false, json: null } });
    });
    bridge.send({ t: 'hello' });
  });
}

/**
 * The Patch inside what the instance holds as JSON: the instance keeps a Patch as it came, and a Factory Patch chosen in the host's
 * browser comes as a Library entry (`{ id, patch, ... }`, with its Provenance); the UI uses the Patch.
 */
function patchOf(value: unknown): unknown {
  const entry = value as { patch?: unknown; schemaVersion?: unknown } | null;
  return typeof entry === 'object' && entry !== null && entry.schemaVersion === undefined && typeof entry.patch === 'object' && entry.patch !== null ? entry.patch : value;
}

/** The Patch with its Macro positions all at 0: the host's positions are not part of what makes two Patches the same. */
const withoutPositions = (patch: PatchJson): string => JSON.stringify({ ...patch, macros: patch.macros.map((m: { value: number }) => ({ ...m, value: 0 })) });

/**
 * The Patch the UI starts from: the instance's (checked, as every incoming Patch is), or `fallback` while it has none or
 * its JSON is damaged; either way with the Macro positions the Plugin host holds, which win over the Patch's own.
 */
export function patchFromInstance(state: Pick<InstanceState, 'json' | 'macros' | 'morphPosition'>, fallback: PatchJson): PatchJson {
  let patch = fallback;
  if (state.json !== null) {
    try {
      const checked = validatePatch(definition, patchOf(JSON.parse(state.json)), 'import');
      if (checked.ok) patch = checked.patch;
    } catch {
      // damaged JSON: the fallback stands
    }
  }
  return { ...patch, macros: patch.macros.map((m: { value: number }, i: number) => ({ ...m, value: state.macros[i] ?? m.value })) };
}

/** The Patch B of an engaged Morph, checked as every incoming Patch is; null when Morph is not engaged or B is missing or damaged. */
function morphB(morph: InstanceMorph | undefined): PatchJson | null {
  if (!morph?.engaged || morph.json === null) return null;
  try {
    const checked = validatePatch(definition, patchOf(JSON.parse(morph.json)), 'import');
    return checked.ok ? checked.patch : null;
  } catch {
    return null;
  }
}

/** The engaged Morph a project reopens with: its Patch B and the position. */
export function morphFromInstance(state: Pick<InstanceState, 'morphPosition' | 'morph'>): { readonly b: PatchJson; readonly position: number } | null {
  const b = morphB(state.morph);
  return b ? { b, position: state.morphPosition } : null;
}

/** How long a Capture waits for the instance's answer. */
const CAPTURE_TIMEOUT_MS = 5000;

const noTap: AudioTap = {
  waveformLength: 2048,
  sampleRate: 0,
  waveform: () => false,
  channelWaveform: () => false,
  spectrum: () => false,
};

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * EngineHost over the Plugin's bridge: the sound is made by the instance, in the Plugin host's audio thread, so this only
 * sends what the player does and reports what the instance reports (docs/adr/0005). There is nothing to load or to resume.
 */
export class PluginEngineHost implements EngineHost {
  readonly #bridge: PluginBridge;
  readonly #listeners = new Set<(snapshot: EngineSnapshot) => void>();
  readonly #outside = new Set<(change: OutsideChange) => void>();
  #snapshot: EngineSnapshot = { status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern };
  readonly output: AudioTap = noTap;
  #held: PatchJson | null = null;
  #moved = false;
  #capturing: { resolve: (r: CaptureResult) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  readonly #fallback: PatchJson | null;

  /** `fallback` is the Patch shown when the instance holds none of its own (it plays the default Patch). */
  constructor(bridge: PluginBridge, fallback: PatchJson | null = null) {
    this.#bridge = bridge;
    this.#fallback = fallback;
    bridge.onMessage((m) => this.#receive(m));
  }

  get snapshot(): EngineSnapshot {
    return this.#snapshot;
  }
  subscribe(listener: (snapshot: EngineSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  onOutsideChange(listener: (change: OutsideChange) => void): () => void {
    this.#outside.add(listener);
    return () => this.#outside.delete(listener);
  }

  async start(): Promise<void> {
    if (this.#snapshot.status === 'ready') return;
    this.#set({ ...this.#snapshot, status: 'ready' });
  }
  async restart(): Promise<void> {
    return this.start();
  }
  async resume(): Promise<void> {}

  /**
   * The instance already holds `patch` (it handed it over when the window opened). The app loads its Patch into the engine as it starts;
   * that first load is not sent back when it is this Patch (Macro positions aside), so the instance keeps the JSON and Provenance it has.
   */
  adopt(patch: PatchJson): void {
    this.#held = patch;
  }

  loadPatch(slot: PatchSlot, patch: ArrayBuffer, source?: PatchJson): void {
    const blob = toBase64(patch);
    // Taking ownership, as the web host does: the caller's buffer is empty afterwards.
    structuredClone(patch, { transfer: [patch] });
    if (slot === 0 && this.#held !== null) {
      const held = this.#held;
      this.#held = null;
      if (source && withoutPositions(source) === withoutPositions(held)) return;
    }
    this.#bridge.send({
      t: 'loadPatch',
      slot,
      blob,
      ...(source ? { json: JSON.stringify(source), macroNames: source.macros.map((m: { name: string }) => m.name) } : {}),
    });
  }
  /** The editor moved a parameter: it sounds at once; the Patch reaches the instance, for the project, with `commitEdit`. */
  setParam(id: number, value: number): void {
    this.#bridge.send({ t: 'param', id, value });
  }
  /** An edit ended: the instance holds the Patch as edited (it saves it with the project), whatever it held before. */
  commitEdit(blob: ArrayBuffer, patch: PatchJson): void {
    this.#held = null;
    this.loadPatch(0, blob, patch);
  }
  /** The Generation running in this window, kept by the instance until it ends: what a closed window leaves is shown as interrupted. */
  saveRunning(data: string | null): void {
    this.#bridge.send({ t: 'running', data });
  }
  /** The window's undo stack, kept by the instance for the next window (never in the project). */
  saveUndo(data: string): void {
    this.#bridge.send({ t: 'undo', data });
  }
  setMacro(index: number, value: number): void {
    this.#moved = true;
    this.#bridge.send({ t: 'macro', index, value });
  }
  noteOn(note: number, velocity: number): void {
    this.#bridge.send({ t: 'noteOn', note, velocity });
  }
  noteOff(note: number): void {
    this.#bridge.send({ t: 'noteOff', note });
  }
  allNotesOff(): void {
    this.#bridge.send({ t: 'allNotesOff' });
  }
  transport(play: boolean): void {
    this.#bridge.send({ t: 'transport', play });
  }
  setLatch(on: boolean): void {
    this.#bridge.send({ t: 'latch', on });
  }
  /** The Plugin has no tempo lock: the Plugin host's tempo always wins. */
  setTempoOverride(_bpm: number): void {}
  pitchBend(value: number): void {
    this.#bridge.send({ t: 'pitchBend', value });
  }
  modWheel(value: number): void {
    this.#bridge.send({ t: 'modWheel', value });
  }
  morphEngage(): void {
    this.#bridge.send({ t: 'morphEngage' });
  }
  morphPosition(value: number): void {
    this.#moved = true;
    this.#bridge.send({ t: 'morphPosition', value });
  }
  morphLeave(): void {
    this.#bridge.send({ t: 'morphLeave' });
  }
  /** The pointer was released: ends the Plugin host's gesture for whatever was moved. */
  endGesture(): void {
    if (!this.#moved) return;
    this.#moved = false;
    this.#bridge.send({ t: 'gestureEnd' });
  }
  /** The instance freezes the blend where the audio thread is, and answers with `captured`. One at a time. */
  capture(): Promise<CaptureResult> {
    if (this.#capturing) return Promise.reject(new Error('Capture is already under way'));
    return new Promise((resolve, reject) => {
      // A Plugin host that neither processes nor flushes never lets the instance answer: do not wait for ever.
      const timer = setTimeout(() => this.#answerCapture(null), CAPTURE_TIMEOUT_MS);
      this.#capturing = { resolve, reject, timer };
      this.#bridge.send({ t: 'capture' });
    });
  }

  #receive(m: InstanceMessage): void {
    switch (m.t) {
      case 'patch': {
        let patch: PatchJson;
        try {
          if (m.json !== null) patch = patchOf(JSON.parse(m.json)) as PatchJson;
          else if (this.#fallback) patch = this.#fallback;
          else return;
        } catch {
          return;
        }
        const macros = m.macros;
        if (macros && Array.isArray(patch.macros)) patch = { ...patch, macros: patch.macros.map((x: { value: number }, i: number) => ({ ...x, value: macros[i] ?? x.value })) };
        let morph: { b: PatchJson | null; position: number } | undefined;
        if (m.morph) {
          const b = morphB(m.morph);
          morph = { b, position: b ? (m.morphPosition ?? 0) : 0 };
        }
        this.#emit({ kind: 'patch', patch, ...(morph ? { morph } : {}) });
        return;
      }
      case 'macro':
        this.#emit({ kind: 'macro', index: m.index, value: m.value });
        return;
      case 'morphPosition':
        this.#emit({ kind: 'morphPosition', value: m.value });
        return;
      case 'status':
        this.#set({ ...this.#snapshot, activeVoices: m.activeVoices, peak: m.peak, pattern: m.pattern });
        return;
      case 'captured':
        this.#answerCapture(m.ok && typeof m.patch === 'string' ? { patch: Uint8Array.from(atob(m.patch), (c) => c.charCodeAt(0)).buffer, side: m.side === 1 ? 1 : 0, dropped: m.dropped ?? [0, 0, 0, 0] } : null);
        return;
      case 'state':
        return; // the answer to `hello`, read by fetchInstanceState
    }
  }
  /** Settles the Capture that is waiting (if any): with `result`, or as failed for null. */
  #answerCapture(result: CaptureResult | null): void {
    const waiting = this.#capturing;
    this.#capturing = null;
    if (!waiting) return;
    clearTimeout(waiting.timer);
    if (result) waiting.resolve(result);
    else waiting.reject(new Error('Capture failed: Morph is not engaged or the Plugin did not answer'));
  }
  #emit(change: OutsideChange): void {
    for (const l of [...this.#outside]) l(change);
  }
  #set(next: EngineSnapshot): void {
    this.#snapshot = next;
    for (const l of [...this.#listeners]) l(next);
  }
}
