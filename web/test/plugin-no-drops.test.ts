import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockDrops } from '../src/engine/noDrops.ts';

// In the Plugin's real window (WebKitGTK) a file dragged in from a desktop does not reach the page as a file: it is a link, and
// dropping it on the page makes the webview navigate away from the app (docs/plugin-window.md, Images). The page takes no drops there.
function drag(type: 'dragover' | 'drop') {
  const effects: string[] = [];
  const e = new Event(type, { cancelable: true }) as Event & { dataTransfer: { dropEffect: string } };
  Object.defineProperty(e, 'dataTransfer', { value: { set dropEffect(v: string) { effects.push(v); } } });
  return { e, effects };
}

test('a drag over the page and a drop on it are cancelled, whatever they carry, so the webview never navigates to a dropped file', () => {
  const target = new EventTarget();
  blockDrops(target);
  const over = drag('dragover');
  target.dispatchEvent(over.e);
  assert.equal(over.e.defaultPrevented, true);
  assert.deepEqual(over.effects, ['none']);
  const drop = drag('drop');
  target.dispatchEvent(drop.e);
  assert.equal(drop.e.defaultPrevented, true);
});

test('a drop that carries no data transfer (not a drag at all) is cancelled the same way', () => {
  const target = new EventTarget();
  blockDrops(target);
  const e = new Event('drop', { cancelable: true });
  target.dispatchEvent(e);
  assert.equal(e.defaultPrevented, true);
});
