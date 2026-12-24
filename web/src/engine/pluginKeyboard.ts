import { isTextField } from '../state/undoShortcuts.ts';
import type { ElementLike } from '../state/undoShortcuts.ts';

// The Plugin's window leaves the computer keyboard to the Plugin host, except while a text field has focus
// (docs/plugin-window.md, Keyboard). This tells the helper process which of the two it is.

export interface FocusSource {
  addEventListener(type: string, listener: () => void, options?: boolean): void;
}

/**
 * Calls `want(true)` while a text field has focus and `want(false)` once none does. `focused` reads the element with
 * focus. It is asked again on every click in a text field, because the Plugin host may have taken the keyboard back.
 * The check is deferred: a click can remove the field (a closed drawer) after its own events, with no `focusout`.
 * `released` is called on every pointer-up that is not in a text field, whatever `want` was told: Windows' webview takes the focus on any click
 * and must hand it back to the Plugin host (docs/plugin-window.md, Windows, Focus). `want` is untouched by it, so the Linux helper sees what it always did.
 * Returns the check itself, to run when the page changes: a field can be removed with no event at all.
 */
export function bindKeyboardCapture(
  target: FocusSource,
  focused: () => ElementLike | null,
  want: (typing: boolean) => void,
  defer: (run: () => void) => void = (run) => void setTimeout(run, 0),
  released: () => void = () => {},
): () => void {
  let typing = false;
  const update = (clicked: boolean) => () =>
    defer(() => {
      const now = isTextField(focused());
      if (clicked && !now) released();
      if (now === typing && !(now && clicked)) return;
      typing = now;
      want(now);
    });
  for (const type of ['focusin', 'focusout', 'keyup']) target.addEventListener(type, update(false), true);
  for (const type of ['pointerup', 'click']) target.addEventListener(type, update(type === 'pointerup'), true);
  return update(false);
}
