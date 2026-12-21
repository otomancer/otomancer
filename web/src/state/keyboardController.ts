// The computer keyboard's behaviour (docs/input.md, Computer keyboard; docs/ui.md, Computer keyboard and focus): which
// keys play, which are shortcuts and which belong to the control that has focus. It works on event-like values and
// small function dependencies, so it is tested without a DOM; `App.svelte` is the adapter.
import { noteForCode } from './keyMap.ts';
import type { HoldState } from './holdState.ts';
import type { KeyboardInput } from './keyboardInput.ts';
import { isTextField, undoRedoShortcut } from './undoShortcuts.ts';
import type { ElementLike } from './undoShortcuts.ts';

export interface TargetLike extends ElementLike {
  /** A control reached with Tab (`:focus-visible`): it keeps the keys that are standard for it. */
  readonly tabFocused?: boolean;
  blur?(): void;
}

export interface KeyEventLike {
  readonly code: string;
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly target: TargetLike | null;
  preventDefault(): void;
}

/** Where the computer keys go (docs/ui.md, Computer keyboard and focus). */
export type KeysTo = 'notes' | 'typing';

export interface KeyboardController {
  keyDown(e: KeyEventLike): void;
  keyUp(e: Pick<KeyEventLike, 'code'>): void;
  /** Window blur or the page hidden: the key ups of held computer keys will never arrive. */
  focusLost(): void;
  /** Focus moved to `target`. Keys switching from notes to typing is a focus loss. */
  focusMoved(target: TargetLike | null): void;
  /** Where keys go with focus on `target` (the top-bar indicator). */
  keysGoTo(target: TargetLike | null): KeysTo;
  /** `allNotesOff`, stop the Pattern, Latch off. */
  panic(): void;
}

export interface KeyboardControllerDeps {
  readonly hold: HoldState;
  readonly input: KeyboardInput;
  readonly store: { readonly state: { readonly latch: boolean }; setLatch(on: boolean): void; undo(): void; redo(): void };
  /** Pattern Play/Stop. */
  togglePlay(): void;
  stopPattern(): void;
  /** Enter: the Prompt sheet in Perform mode, the composer in Generate mode. */
  focusPrompt(): void;
  /** Whether the engine can play now; when it cannot, a note key is refused. */
  canPlay(): boolean;
  onRefused(): void;
  /** ← / →: the previous / next Patch in the Library under the rail's active filter. */
  stepLibrary(direction: -1 | 1): void;
  /** `-`: switches between Generate mode and Perform mode. */
  toggleMode(): void;
  /** Perform mode's Prompt sheet is open: keys type, whatever has focus (docs/ui.md, Computer keyboard and focus). */
  promptSheetOpen(): boolean;
  /** False in the Plugin, where the computer keys are the Plugin host's: nothing plays or acts (docs/input.md). Default true. */
  readonly computerKeys?: boolean;
}

/** The keys that are standard for a control reached with Tab: they stay with it. */
const CONTROL_KEYS = new Set(['Space', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End']);

export function createKeyboardController(deps: KeyboardControllerDeps): KeyboardController {
  const { hold, input, store } = deps;
  const down = new Map<string, number>(); // code -> note, so the release matches the note that was pressed
  let lastGoesTo: KeysTo = 'notes';

  const keysGoTo = (target: TargetLike | null) => (deps.promptSheetOpen() || isTextField(target) ? 'typing' : 'notes');

  const controller: KeyboardController = {
    keyDown(e) {
      if (e.isComposing) return;
      if (isTextField(e.target)) {
        if (e.code === 'Escape' || e.key === 'Escape') e.target?.blur?.();
        return;
      }
      if (deps.computerKeys === false || deps.promptSheetOpen()) return;
      const history = undoRedoShortcut(e);
      if (history) {
        e.preventDefault();
        if (history === 'undo') store.undo();
        else store.redo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.shiftKey && e.code === 'Backspace') {
        e.preventDefault();
        controller.panic();
        return;
      }

      const note = noteForCode(e.code, input.state.octave);
      if (note !== null) {
        e.preventDefault();
        if (e.repeat) return;
        if (!deps.canPlay()) return deps.onRefused();
        down.set(e.code, note);
        hold.keyDown(`computer:${e.code}`, note, input.state.velocity);
        return;
      }

      if (e.shiftKey) return;
      // A control reached with Tab keeps its standard keys (Space, Enter, arrows, ...).
      if (e.target?.tabFocused && CONTROL_KEYS.has(e.code)) return;

      switch (e.code) {
        case 'Space':
          e.preventDefault();
          if (!e.repeat) deps.togglePlay();
          return;
        case 'Enter':
          e.preventDefault();
          if (!e.repeat) deps.focusPrompt();
          return;
        case 'Digit1':
          e.preventDefault();
          if (!e.repeat) store.setLatch(!store.state.latch);
          return;
        case 'ArrowUp':
          e.preventDefault();
          input.shiftOctave(1);
          return;
        case 'ArrowDown':
          e.preventDefault();
          input.shiftOctave(-1);
          return;
        case 'ArrowLeft':
        case 'ArrowRight':
          e.preventDefault();
          if (!e.repeat) deps.stepLibrary(e.code === 'ArrowLeft' ? -1 : 1);
          return;
        case 'Minus':
          e.preventDefault();
          if (!e.repeat) deps.toggleMode();
          return;
      }
    },
    keyUp(e) {
      if (!down.delete(e.code)) return;
      hold.keyUp(`computer:${e.code}`);
    },
    focusLost() {
      down.clear();
      hold.releaseKind('computer');
    },
    focusMoved(target) {
      const goesTo = keysGoTo(target);
      if (lastGoesTo === 'notes' && goesTo === 'typing') controller.focusLost();
      lastGoesTo = goesTo;
    },
    keysGoTo,
    panic() {
      down.clear();
      hold.panic();
      deps.stopPattern();
      if (store.state.latch) store.setLatch(false);
    },
  };
  return controller;
}
