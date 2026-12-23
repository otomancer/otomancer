// The Plugin's page takes no drops (docs/plugin-window.md, Images). Run in the real window under WebKitGTK, a file dragged in from a
// desktop reaches the page as a link, not as a file, and a drop the page does not cancel makes the webview navigate to it, replacing
// the app. So every drag over the page and every drop on it is cancelled, whatever it carries.

interface Dropping {
  addEventListener(type: string, listener: (e: Event) => void, capture?: boolean): void;
}

/** Cancels all `dragover` and `drop` events on `target`, before any handler of the page sees them. */
export function blockDrops(target: Dropping): void {
  for (const type of ['dragover', 'drop']) {
    target.addEventListener(
      type,
      (e) => {
        e.preventDefault();
        const transfer = (e as Event & { dataTransfer?: { dropEffect: string } | null }).dataTransfer;
        if (transfer) transfer.dropEffect = 'none';
      },
      true,
    );
  }
}
