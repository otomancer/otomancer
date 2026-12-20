// The typed message protocol between the UI (main thread) and the engine worklet, over `port.postMessage`.
// Inbound messages are applied by the worklet at block boundaries (docs/architecture.md, UI <-> worklet protocol).

/** Slot A is the sounding Patch; slot B is the Morph partner. */
export type PatchSlot = 0 | 1;

export type InboundMessage =
  /** `patch` is the flat binary Patch; it is transferred, so the sender's buffer is detached. */
  | { readonly type: 'loadPatch'; readonly slot: PatchSlot; readonly patch: ArrayBuffer }
  | { readonly type: 'setParam'; readonly id: number; readonly value: number }
  /** A Macro position, 0..1; the core smooths towards it at control rate. Never stored, never an undo step. */
  | { readonly type: 'macroPosition'; readonly index: number; readonly value: number }
  | { readonly type: 'noteOn'; readonly note: number; readonly velocity: number }
  | { readonly type: 'noteOff'; readonly note: number }
  | { readonly type: 'allNotesOff' }
  /** Pitch bend, -1..+1; the range is the Patch's `voice.bendRange`. */
  | { readonly type: 'pitchBend'; readonly value: number }
  /** Mod wheel (CC 1), 0..1. */
  | { readonly type: 'modWheel'; readonly value: number }
  /** Pattern Play (true) or Stop (false). The Pattern never starts any other way than a gesture. */
  | { readonly type: 'transport'; readonly play: boolean }
  /** Latch, a runtime performance control: released keys stay held. */
  | { readonly type: 'latch'; readonly on: boolean }
  /** The user's tempo (the app's tempo lock); 0 clears it and the Patch's tempo applies. */
  | { readonly type: 'tempoOverride'; readonly bpm: number }
  /** Starts blending slot A with slot B at position 0 (nothing happens while no Patch B was loaded). */
  | { readonly type: 'morphEngage' }
  /** The Morph position, 0..1; the core smooths it. Ignored while Morph is off. A performance control, never an undo step. */
  | { readonly type: 'morphPosition'; readonly value: number }
  /** Back to slot A as loaded. */
  | { readonly type: 'morphLeave' }
  /** Freezes the blend at the current position; answered by `captured` (not at all while Morph is off). */
  | { readonly type: 'capture' };

/** The core's read-only Pattern state: the step clock (or a drone) runs, Play was pressed, the step that played last (-1: none). */
export interface PatternStatus {
  readonly running: boolean;
  readonly playing: boolean;
  readonly step: number;
}
export const noPattern: PatternStatus = { running: false, playing: false, step: -1 };

export type OutboundMessage =
  | { readonly type: 'ready' }
  /**
   * Sent at about 30 Hz, only when something changed. `peak` is the largest output sample since the last status.
   * `effective` holds every Engine parameter's effective (pre-modulation) value in real units, indexed by numeric id.
   */
  | {
      readonly type: 'status';
      readonly activeVoices: number;
      readonly peak: number;
      readonly effective: readonly number[];
      readonly pattern: PatternStatus;
    }
  | { readonly type: 'error'; readonly message: string }
  /** The answer to `capture`: the binary Patch, the side that dominated the discrete settings, and the Macro targets dropped per Macro. */
  | { readonly type: 'captured'; readonly patch: ArrayBuffer; readonly side: 0 | 1; readonly dropped: readonly number[] }
  /** The core trapped. The engine is dead until the app recreates the node. */
  | { readonly type: 'stopped'; readonly message: string };

/** What the main thread hands the worklet through `processorOptions`: the already compiled core. */
export interface EngineProcessorOptions {
  readonly module: WebAssembly.Module;
}

export const processorName = 'otomancer-engine';

/** The slice of MessagePort both sides use, so tests can substitute a fake. */
export interface MessagePortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** Objects to transfer rather than copy when posting a message. */
export function transferListOf(message: InboundMessage): Transferable[] {
  return message.type === 'loadPatch' ? [message.patch] : [];
}

/** What a Capture hands back (see the `captured` message). */
export interface CaptureResult {
  readonly patch: ArrayBuffer;
  readonly side: 0 | 1;
  readonly dropped: readonly number[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Narrows data that arrived over the port; anything else is ignored by the receiver. */
export function parseInbound(data: unknown): InboundMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case 'loadPatch':
      return (data.slot === 0 || data.slot === 1) && data.patch instanceof ArrayBuffer
        ? { type: 'loadPatch', slot: data.slot, patch: data.patch }
        : null;
    case 'setParam':
      return typeof data.id === 'number' && typeof data.value === 'number' ? { type: 'setParam', id: data.id, value: data.value } : null;
    case 'macroPosition':
      return typeof data.index === 'number' && typeof data.value === 'number'
        ? { type: 'macroPosition', index: data.index, value: data.value }
        : null;
    case 'noteOn':
      return typeof data.note === 'number' && typeof data.velocity === 'number'
        ? { type: 'noteOn', note: data.note, velocity: data.velocity }
        : null;
    case 'noteOff':
      return typeof data.note === 'number' ? { type: 'noteOff', note: data.note } : null;
    case 'allNotesOff':
      return { type: 'allNotesOff' };
    case 'pitchBend':
      return typeof data.value === 'number' ? { type: 'pitchBend', value: data.value } : null;
    case 'modWheel':
      return typeof data.value === 'number' ? { type: 'modWheel', value: data.value } : null;
    case 'transport':
      return typeof data.play === 'boolean' ? { type: 'transport', play: data.play } : null;
    case 'latch':
      return typeof data.on === 'boolean' ? { type: 'latch', on: data.on } : null;
    case 'tempoOverride':
      return typeof data.bpm === 'number' ? { type: 'tempoOverride', bpm: data.bpm } : null;
    case 'morphEngage':
      return { type: 'morphEngage' };
    case 'morphLeave':
      return { type: 'morphLeave' };
    case 'capture':
      return { type: 'capture' };
    case 'morphPosition':
      return typeof data.value === 'number' ? { type: 'morphPosition', value: data.value } : null;
    default:
      return null;
  }
}

const isPatternStatus = (v: unknown): v is PatternStatus =>
  isObject(v) && typeof v.running === 'boolean' && typeof v.playing === 'boolean' && typeof v.step === 'number';

export function parseOutbound(data: unknown): OutboundMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case 'ready':
      return { type: 'ready' };
    case 'status':
      return typeof data.activeVoices === 'number' &&
        typeof data.peak === 'number' &&
        Array.isArray(data.effective) &&
        data.effective.every((v) => typeof v === 'number') &&
        isPatternStatus(data.pattern)
        ? { type: 'status', activeVoices: data.activeVoices, peak: data.peak, effective: data.effective as number[], pattern: data.pattern }
        : null;
    case 'captured':
      return data.patch instanceof ArrayBuffer && (data.side === 0 || data.side === 1) && Array.isArray(data.dropped) && data.dropped.every((v) => typeof v === 'number')
        ? { type: 'captured', patch: data.patch, side: data.side, dropped: data.dropped as number[] }
        : null;
    case 'error':
      return typeof data.message === 'string' ? { type: 'error', message: data.message } : null;
    case 'stopped':
      return typeof data.message === 'string' ? { type: 'stopped', message: data.message } : null;
    default:
      return null;
  }
}
