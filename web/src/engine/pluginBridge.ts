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
  /** Freezes the blend on the instance's audio thread; answered by `captured`. */
  | { readonly t: 'capture' }
  /** The player let go of a control: the Plugin host's gestures end. */
  | { readonly t: 'gestureEnd' }
  | { readonly t: 'noteOn'; readonly note: number; readonly velocity: number }
  | { readonly t: 'noteOff'; readonly note: number }
  | { readonly t: 'allNotesOff' }
  | { readonly t: 'pitchBend'; readonly value: number }
  | { readonly t: 'modWheel'; readonly value: number }
  | { readonly t: 'transport'; readonly play: boolean }
  | { readonly t: 'latch'; readonly on: boolean }
  /** An engine parameter the editor moved, by its number in the Patch schema: it sounds at once. The Patch follows in `loadPatch`. */
  | { readonly t: 'param'; readonly id: number; readonly value: number }
  /** The window's undo stack as the opaque text it made: the instance keeps it for the next window and never saves it in the project. */
  | { readonly t: 'undo'; readonly data: string }
  /** A request to the Plugin's Library on disk ([Library, Storage](../../../docs/library.md#storage)); answered by `libraryResult` with the same `id`. */
  | ({ readonly t: 'library'; readonly id: number } & LibraryRequest)
  /** The Plugin's settings file ([Plugin MIDI and settings](../../../docs/plugin-midi.md)): `get` it, or `put` the whole object; answered by `settingsResult` with the same `id`. */
  | { readonly t: 'settings'; readonly id: number; readonly op: 'get' }
  | { readonly t: 'settings'; readonly id: number; readonly op: 'put'; readonly value: Readonly<Record<string, unknown>> }
  /**
   * The provider keys object (the text the page keeps as `otomancer.keys`) in the instance's keychain or private file, never in the page's
   * own storage ([Privacy, Plugin](../../../docs/privacy.md)): `get` it, `put` it whole, or `delete` it; answered by `keysResult` with the same `id`.
   */
  | { readonly t: 'keys'; readonly id: number; readonly op: 'get' | 'delete' }
  | { readonly t: 'keys'; readonly id: number; readonly op: 'put'; readonly value: string }
  /** The Generation the window is running, as one opaque text (null: none, it ended). A window that closes in the middle leaves it interrupted. */
  | { readonly t: 'running'; readonly data: string | null }
  /** Arms MIDI learn for a target (0-3 the Macros, 4 the Morph position), or cancels it (null): the next CC arrives as `learned`. */
  | { readonly t: 'learn'; readonly target: number | null };

/** What the page asks of the Library folder: `LibraryStorage`'s operations, and the Factory Patches marked as favourites. */
export type LibraryRequest =
  | { readonly op: 'getAll'; readonly store: LibraryStore }
  | { readonly op: 'put'; readonly store: LibraryStore; readonly value: unknown }
  | { readonly op: 'delete'; readonly store: LibraryStore; readonly key: string }
  | { readonly op: 'deleteMany'; readonly store: LibraryStore; readonly keys: readonly string[] }
  | { readonly op: 'clear'; readonly store: LibraryStore }
  /** A file for the user (the webview has no download): the answer's `value` is the path it was saved at. */
  | { readonly op: 'export'; readonly name: string; readonly text: string }
  | { readonly op: 'getFavourites' }
  | { readonly op: 'putFavourites'; readonly value: readonly string[] };
export type LibraryStore = 'entries' | 'generations';

/** The Morph the instance holds (Patch B as saved, whether Morph is engaged): the Morph position is the host parameter, sent beside it. */
export interface InstanceMorph {
  readonly engaged: boolean;
  readonly json: string | null;
}

/** What the instance reports: the answer to `hello`, then every change made outside the UI, and the engine's status. */
export type InstanceMessage =
  /** `json` is the current Patch A as the project saved it, or null while the instance has none (it plays the default Patch). */
  | { readonly t: 'state'; readonly json: string | null; readonly macros: readonly number[]; readonly morphPosition: number; readonly morph?: InstanceMorph; readonly undo?: string; readonly interrupted?: string }
  /** A Patch from the Plugin host (preset, project), with the Macro positions it holds; `json` null: the default Patch. */
  | { readonly t: 'patch'; readonly json: string | null; readonly macros?: readonly number[]; readonly morph?: InstanceMorph; readonly morphPosition?: number }
  /** The answer to `capture`: the frozen blend as a binary Patch in base64, the side that dominated the discrete settings, the Macro targets dropped. `ok` false: nothing was captured. */
  | { readonly t: 'captured'; readonly ok: boolean; readonly patch?: string; readonly side?: 0 | 1; readonly dropped?: readonly number[] }
  | { readonly t: 'macro'; readonly index: number; readonly value: number }
  | { readonly t: 'morphPosition'; readonly value: number }
  /**
   * The answer to a Library request. A `getAll` comes in several lines with the same `id`, each with `done: false` but the last, which
   * also names the files that were damaged and skipped. `getFavourites` answers with `value`: the list, or null where there is none.
   */
  | { readonly t: 'libraryResult'; readonly id: number; readonly ok: boolean; readonly done?: boolean; readonly items?: readonly unknown[]; readonly damaged?: readonly string[]; readonly value?: unknown }
  /** Another instance or process changed the Library folder. */
  | { readonly t: 'libraryChanged' }
  /** The answer to a settings request: `value` is the settings object, or null where there is none (a `put` answers with what it stored). */
  | { readonly t: 'settingsResult'; readonly id: number; readonly ok: boolean; readonly value: Readonly<Record<string, unknown>> | null }
  /** The answer to a keys request: `value` is the keys object (null where there is none), `where` what holds it (`none`: nothing could). */
  | { readonly t: 'keysResult'; readonly id: number; readonly ok: boolean; readonly value: string | null; readonly where: 'keychain' | 'file' | 'none' }
  /** Another instance or process changed the settings file. */
  | { readonly t: 'settingsChanged'; readonly value: Readonly<Record<string, unknown>> | null }
  /** The CC that arrived while learn was armed; `reserved` ones (1, 64, 120-127) have a fixed meaning and cannot be learned, and learn stays armed. */
  | { readonly t: 'learned'; readonly target: number; readonly cc: number; readonly reserved: boolean }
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
