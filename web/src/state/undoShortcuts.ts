// Undo / redo keys (docs/input.md, Shortcuts): Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, Ctrl+Y. Matched by `key`, so on AZERTY
// undo is the key labelled Z.

export interface KeyLike {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  /** A key during an IME composition belongs to the composition (docs/input.md). */
  readonly isComposing?: boolean;
}

export function undoRedoShortcut(e: KeyLike): 'undo' | 'redo' | null {
  if (e.isComposing || e.altKey || (!e.ctrlKey && !e.metaKey)) return null;
  const key = e.key.toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) return 'redo';
  return null;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

export interface ElementLike {
  readonly tagName: string;
  readonly type?: string;
  readonly isContentEditable?: boolean;
}

/** Whether keys typed here are text, so the browser's own undo applies instead of the app's. */
export function isTextField(el: ElementLike | null): boolean {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TEXT_INPUT_TYPES.has((el.type ?? 'text').toLowerCase());
}
