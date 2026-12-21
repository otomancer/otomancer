// The messages between the Plugin's window and the instance behind it (docs/plugin-window.md). One JSON object each way.
// The instance owns the state (docs/adr/0005): the UI asks for it with `hello`, then receives every change, and sends its edits.

/** What the UI sends to the instance. */
export type UiMessage =
  /** The window opened: answer with `state`. */
  | { readonly t: 'hello' }
  /** `blob` is the flat binary Patch in base64; `json` and `macroNames` are what the instance saves with it (absent when the caller had none). */
  | { readonly t: 'loadPatch'; readonly slot: 0 | 1; readonly blob: string; readonly json?: string; readonly macroNames?: readonly string[] }
  | { readonly t: 'macro'; readonly index: number; readonly value: number }
  | { readonly t: 'morphEngage' }
  | { readonly t: 'morphPosition'; readonly value: number }
  | { readonly t: 'morphLeave' }
  /** The player let go of a control: the Plugin host's gestures end. */
  | { readonly t: 'gestureEnd' }
  | { readonly t: 'noteOn'; readonly note: number; readonly velocity: number }
  | { readonly t: 'noteOff'; readonly note: number }
  | { readonly t: 'allNotesOff' }
  | { readonly t: 'pitchBend'; readonly value: number }
  | { readonly t: 'modWheel'; readonly value: number }
  | { readonly t: 'transport'; readonly play: boolean }
  | { readonly t: 'latch'; readonly on: boolean };

/** What the instance reports: the answer to `hello`, then every change made outside the UI, and the engine's status. */
export type InstanceMessage =
  /** `json` is the current Patch A as the project saved it, or null while the instance has none (it plays the default Patch). */
  | { readonly t: 'state'; readonly json: string | null; readonly macros: readonly number[]; readonly morphPosition: number }
  /** A Patch from the Plugin host (preset, project), with the Macro positions it holds; `json` null: the default Patch. */
  | { readonly t: 'patch'; readonly json: string | null; readonly macros?: readonly number[] }
  | { readonly t: 'macro'; readonly index: number; readonly value: number }
  | { readonly t: 'morphPosition'; readonly value: number }
  | { readonly t: 'status'; readonly activeVoices: number; readonly peak: number; readonly pattern: { readonly running: boolean; readonly playing: boolean; readonly step: number } };

/** The only thing the UI knows of the native side. */
export interface PluginBridge {
  send(message: UiMessage): void;
  /** Calls `listener` for every message from the instance; returns the unsubscribe function. */
  onMessage(listener: (message: InstanceMessage) => void): () => void;
}

/** The names the helper process gives the page (docs/plugin-window.md). */
interface BridgeWindow {
  otomancerSend?: (line: string) => unknown;
  otomancerReceive?: (line: string) => void;
}

/**
 * The bridge in the Plugin's webview: `otomancerSend` is bound by the helper process (choc), and the helper calls
 * `otomancerReceive` with each message from the instance. The helper's binding returns a promise nobody needs.
 */
export function webviewBridge(target: BridgeWindow = window as unknown as BridgeWindow): PluginBridge {
  const listeners = new Set<(m: InstanceMessage) => void>();
  target.otomancerReceive = (line) => {
    let message: InstanceMessage;
    try {
      message = JSON.parse(line) as InstanceMessage;
    } catch {
      return;
    }
    for (const l of [...listeners]) l(message);
  };
  return {
    send: (message) => void target.otomancerSend?.(JSON.stringify(message)),
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
