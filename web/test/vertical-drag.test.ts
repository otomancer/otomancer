import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindVerticalDrag } from '../src/engine/verticalDrag.ts';

/** A range input as the drag sees it: 100 px tall, at y 200. */
function knob() {
  const events: string[] = [];
  return {
    events,
    min: '0',
    max: '1',
    value: '0',
    matches: (selector: string) => selector === '.dial input',
    getBoundingClientRect: () => ({ top: 200, height: 100 }),
    setPointerCapture: () => {},
    dispatchEvent: (e: Event) => (events.push(e.type), true),
  };
}
function setup() {
  const listeners = new Map<string, (e: unknown) => void>();
  bindVerticalDrag({ addEventListener: (type: string, l: (e: unknown) => void) => void listeners.set(type, l) }, '.dial input');
  let prevented = 0;
  const fire = (type: string, target: unknown, clientY: number, button = 0) =>
    listeners.get(type)!({ target, clientY, button, pointerId: 1, preventDefault: () => prevented++ });
  return { fire, prevented: () => prevented };
}

test('pressing and dragging up and down sets the value by height, bottom 0 and top 1, and tells the input', () => {
  const k = knob();
  const { fire, prevented } = setup();
  fire('pointerdown', k, 275);
  assert.equal(Number(k.value), 0.25);
  fire('pointermove', k, 225);
  assert.equal(Number(k.value), 0.75);
  fire('pointermove', k, 0);
  assert.equal(Number(k.value), 1);
  fire('pointermove', k, 900);
  assert.equal(Number(k.value), 0);
  assert.deepEqual(k.events, ['input', 'input', 'input', 'input']);
  assert.equal(prevented(), 1, "the webview's own slider drag is kept out");
});

test('after the release, or for anything but the knobs and the main button, nothing moves', () => {
  const k = knob();
  const other = { ...knob(), matches: () => false };
  const { fire } = setup();
  fire('pointerdown', k, 250, 2);
  fire('pointerdown', other, 250);
  fire('pointermove', k, 210);
  assert.equal(k.value, '0');
  fire('pointerdown', k, 250);
  fire('pointerup', k, 250);
  fire('pointermove', k, 210);
  assert.equal(Number(k.value), 0.5);
});
