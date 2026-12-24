import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bindKeyboardCapture } from '../src/engine/pluginKeyboard.ts';
import type { ElementLike } from '../src/state/undoShortcuts.ts';

function setup() {
  const listeners = new Map<string, () => void>();
  const asked: boolean[] = [];
  let focus: ElementLike | null = null;
  const released: string[] = [];
  const check = bindKeyboardCapture({ addEventListener: (type, l) => void listeners.set(type, l) }, () => focus, (typing) => asked.push(typing), (run) => run(), () => released.push('released'));
  const fire = (type: string, to: ElementLike | null) => {
    focus = to;
    listeners.get(type)!();
  };
  const remove = () => {
    focus = null;
    check();
  };
  return { fire, asked, remove, released };
}
const text: ElementLike = { tagName: 'INPUT', type: 'search' };
const knob: ElementLike = { tagName: 'INPUT', type: 'range' };
const button: ElementLike = { tagName: 'BUTTON' };

test('the keyboard is asked for when a text field takes focus and given back when it loses it', () => {
  const { fire, asked } = setup();
  fire('focusin', button);
  fire('focusin', knob);
  assert.deepEqual(asked, []);
  fire('focusin', text);
  fire('keyup', text);
  assert.deepEqual(asked, [true]);
  fire('focusout', null);
  assert.deepEqual(asked, [true, false]);
});

test('a click in the focused text field asks again, and one that removed the field gives the keyboard back', () => {
  const { fire, asked } = setup();
  fire('focusin', text);
  fire('pointerup', text);
  assert.deepEqual(asked, [true, true]);
  fire('click', null); // the drawer closed with no focusout
  assert.deepEqual(asked, [true, true, false]);
});

test('a focused field removed with no event is noticed by the check, which asks for nothing otherwise', () => {
  const { fire, asked, remove } = setup();
  fire('focusin', text);
  remove();
  assert.deepEqual(asked, [true, false]);
  remove();
  assert.deepEqual(asked, [true, false]);
});

test('a click outside a text field says the page took no keys, apart from the keyboard requests (so the Linux helper sees none more than before)', () => {
  const { fire, asked, released } = setup();
  fire('pointerup', knob);
  fire('pointerup', button);
  fire('pointerup', null);
  assert.deepEqual(asked, []);
  assert.equal(released.length, 3);
  fire('focusin', text);
  fire('pointerup', text);
  assert.deepEqual(asked, [true, true]);
  assert.equal(released.length, 3); // a click in a text field wants the keys: nothing is given back
  fire('click', knob);
  assert.equal(released.length, 3); // only the pointer-up counts, not the click that follows it
});
