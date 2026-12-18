// The typed message protocol between the UI (main thread) and the engine worklet, over `port.postMessage`.
// Inbound messages are applied by the worklet at block boundaries (docs/architecture.md, UI <-> worklet protocol).

/** Slot A is the sounding Patch; slot B is the Morph partner (not rendered yet). */
export type PatchSlot = 0 | 1;

export type InboundMessage =
  /** `patch` is the flat binary Patch; it is transferred, so the sender's buffer is detached. */
  | { readonly type: 'loadPatch'; readonly slot: PatchSlot; readonly patch: ArrayBuffer }
  | { readonly type: 'setParam'; readonly id: number; readonly value: number }
  /** A Macro position, 0..1; the core smooths towards it at control rate. Never stored, never an undo step. */
  | { readonly type: 'macroPosition'; readonly index: number; readonly value: number }
  | { readonly type: 'noteOn'; readonly note: number; readonly velocity: number }
  | { readonly type: 'noteOff'; readonly note: number }
  | { readonly type: 'allNotesOff' };

export type OutboundMessage =
  | { readonly type: 'ready' }
  /**
   * Sent at about 30 Hz, only when something changed. `peak` is the largest output sample since the last status.
   * `effective` holds every Engine parameter's effective (pre-modulation) value in real units, indexed by numeric id.
   */
  | { readonly type: 'status'; readonly activeVoices: number; readonly peak: number; readonly effective: readonly number[] }
  | { readonly type: 'error'; readonly message: string }
  /** The core trapped. The engine is dead until the app recreates the node. */
  | { readonly type: 'stopped'; readonly message: string };

/** What the main thread hands the worklet through `processorOptions`: the already compiled core. */
export interface EngineProcessorOptions {
  readonly module: WebAssembly.Module;
}

export const processorName = 'llm-synth-engine';

/** The slice of MessagePort both sides use, so tests can substitute a fake. */
export interface MessagePortLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

/** Objects to transfer rather than copy when posting a message. */
export function transferListOf(message: InboundMessage): Transferable[] {
  return message.type === 'loadPatch' ? [message.patch] : [];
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
    default:
      return null;
  }
}

export function parseOutbound(data: unknown): OutboundMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case 'ready':
      return { type: 'ready' };
    case 'status':
      return typeof data.activeVoices === 'number' &&
        typeof data.peak === 'number' &&
        Array.isArray(data.effective) &&
        data.effective.every((v) => typeof v === 'number')
        ? { type: 'status', activeVoices: data.activeVoices, peak: data.peak, effective: data.effective as number[] }
        : null;
    case 'error':
      return typeof data.message === 'string' ? { type: 'error', message: data.message } : null;
    case 'stopped':
      return typeof data.message === 'string' ? { type: 'stopped', message: data.message } : null;
    default:
      return null;
  }
}
