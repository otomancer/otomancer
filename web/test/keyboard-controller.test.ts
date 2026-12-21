import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHoldState } from '../src/state/holdState.ts';
import { createKeyboardInput } from '../src/state/keyboardInput.ts';
import { createKeyboardController } from '../src/state/keyboardController.ts';
import type { KeyEventLike, TargetLike } from '../src/state/keyboardController.ts';

const body: TargetLike = { tagName: 'BODY' };
const textInput: TargetLike = { tagName: 'INPUT', type: 'text', blur: () => calls.push('blur') };
const tabbedSlider: TargetLike = { tagName: 'INPUT', type: 'range', tabFocused: true };
let calls: string[] = [];

function setup(options: { playable?: boolean; patternPlaying?: boolean; sheet?: () => boolean; computerKeys?: boolean } = {}) {
  calls = [];
  const hold = createHoldState({
    noteOn: (n, v) => calls.push(`on ${n} ${v}`),
    noteOff: (n) => calls.push(`off ${n}`),
    allNotesOff: () => calls.push('allOff'),
  });
  const input = createKeyboardInput({});
  let latch = false;
  const controller = createKeyboardController({
    hold,
    input,
    store: {
      get state() {
        return { latch };
      },
      setLatch: (on) => {
        latch = on;
        calls.push(`latch ${on}`);
      },
      undo: () => calls.push('undo'),
      redo: () => calls.push('redo'),
    },
    togglePlay: () => calls.push('togglePlay'),
    stopPattern: () => calls.push('stopPattern'),
    focusPrompt: () => calls.push('prompt'),
    canPlay: () => options.playable ?? true,
    onRefused: () => calls.push('refused'),
    stepLibrary: (d) => calls.push(`step ${d}`),
    toggleMode: () => calls.push('mode'),
    promptSheetOpen: options.sheet ?? (() => false),
    computerKeys: options.computerKeys,
  });
  return { controller, input, hold };
}

function key(code: string, extra: Partial<KeyEventLike> = {}): KeyEventLike & { prevented: boolean } {
  const e = {
    code,
    key: extra.key ?? code,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    target: body,
    prevented: false,
    preventDefault() {
      e.prevented = true;
    },
    ...extra,
  };
  return e;
}

test('a note key plays the note at the fixed velocity, and its key up releases it', () => {
  const { controller } = setup();
  const down = key('KeyZ');
  controller.keyDown(down);
  controller.keyUp(key('KeyZ'));
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
  assert.equal(down.prevented, true);
});

test('the Vel setting and the octave offset apply, and the release matches the note that was pressed', () => {
  const { controller, input } = setup();
  input.setVelocity(64);
  input.setOctave(1);
  controller.keyDown(key('KeyQ'));
  input.setOctave(-1); // changed while the key is down
  controller.keyUp(key('KeyQ'));
  assert.deepEqual(calls, ['on 72 64', 'off 72']);
});

test('key repeat is ignored but still stops the browser acting on the key', () => {
  const { controller } = setup();
  controller.keyDown(key('KeyZ'));
  const again = key('KeyZ', { repeat: true });
  controller.keyDown(again);
  assert.deepEqual(calls, ['on 48 100']);
  assert.equal(again.prevented, true);
});

test('keys in a text field type: no notes, no shortcuts, nothing prevented', () => {
  const { controller } = setup();
  for (const code of ['KeyZ', 'Space', 'Digit1', 'ArrowUp', 'Enter']) {
    const e = key(code, { target: textInput });
    controller.keyDown(e);
    assert.equal(e.prevented, false, code);
  }
  assert.deepEqual(calls, []);
});

test('Esc in a text field leaves the field', () => {
  const { controller } = setup();
  controller.keyDown(key('Escape', { key: 'Escape', target: textInput }));
  assert.deepEqual(calls, ['blur']);
});

test('keys during an IME composition are ignored', () => {
  const { controller } = setup();
  controller.keyDown(key('KeyZ', { isComposing: true }));
  controller.keyDown(key('Space', { isComposing: true }));
  assert.deepEqual(calls, []);
});

test('modified keys are not notes', () => {
  const { controller } = setup();
  controller.keyDown(key('KeyC', { ctrlKey: true, key: 'c' }));
  controller.keyDown(key('KeyC', { metaKey: true, key: 'c' }));
  controller.keyDown(key('KeyC', { altKey: true, key: 'c' }));
  assert.deepEqual(calls, []);
});

test('notes are refused while the engine cannot play, with no hold recorded', () => {
  const { controller, hold } = setup({ playable: false });
  controller.keyDown(key('KeyZ'));
  assert.deepEqual(calls, ['refused']);
  assert.equal(hold.heldNotes().size, 0);
});

test('Space toggles the Pattern and never scrolls', () => {
  const { controller } = setup();
  const e = key('Space', { key: ' ' });
  controller.keyDown(e);
  assert.deepEqual(calls, ['togglePlay']);
  assert.equal(e.prevented, true);
});

test('Enter goes to the Prompt; 1 toggles Latch', () => {
  const { controller } = setup();
  controller.keyDown(key('Enter', { key: 'Enter' }));
  controller.keyDown(key('Digit1', { key: '1' }));
  controller.keyDown(key('Digit1', { key: '1' }));
  assert.deepEqual(calls, ['prompt', 'latch true', 'latch false']);
});

test('shift+1 is not the Latch shortcut', () => {
  const { controller } = setup();
  controller.keyDown(key('Digit1', { key: '!', shiftKey: true }));
  assert.deepEqual(calls, []);
});

test('up and down shift the shared octave and stop at the ends', () => {
  const { controller, input } = setup();
  const up = key('ArrowUp', { key: 'ArrowUp' });
  controller.keyDown(up);
  assert.equal(input.state.octave, 1);
  assert.equal(up.prevented, true);
  controller.keyDown(key('ArrowDown', { key: 'ArrowDown' }));
  controller.keyDown(key('ArrowDown', { key: 'ArrowDown' }));
  assert.equal(input.state.octave, -1);
  for (let i = 0; i < 9; i++) controller.keyDown(key('ArrowDown', { key: 'ArrowDown' }));
  assert.equal(input.state.octave, -4);
});

test('undo and redo are matched by the key label (AZERTY Z), not the position', () => {
  const { controller } = setup();
  const undo = key('KeyW', { key: 'z', ctrlKey: true });
  controller.keyDown(undo);
  controller.keyDown(key('KeyW', { key: 'Z', metaKey: true, shiftKey: true }));
  controller.keyDown(key('KeyY', { key: 'y', ctrlKey: true }));
  assert.deepEqual(calls, ['undo', 'redo', 'redo']);
  assert.equal(undo.prevented, true);
});

test('undo in a text field is the browser own', () => {
  const { controller } = setup();
  const e = key('KeyZ', { key: 'z', ctrlKey: true, target: textInput });
  controller.keyDown(e);
  assert.deepEqual(calls, []);
  assert.equal(e.prevented, false);
});

test('a control reached with Tab keeps its standard keys, but note keys and 1 still work', () => {
  const { controller, input } = setup();
  for (const code of ['Space', 'Enter', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'Home']) {
    const e = key(code, { key: code, target: tabbedSlider });
    controller.keyDown(e);
    assert.equal(e.prevented, false, code);
  }
  assert.deepEqual(calls, []);
  assert.equal(input.state.octave, 0);
  controller.keyDown(key('KeyZ', { target: tabbedSlider }));
  controller.keyDown(key('Digit1', { key: '1', target: tabbedSlider }));
  assert.deepEqual(calls, ['on 48 100', 'latch true']);
});

test('Shift+Backspace is Panic: notes off, the Pattern stopped, Latch off', () => {
  const { controller } = setup();
  controller.keyDown(key('Digit1', { key: '1' }));
  controller.keyDown(key('KeyZ'));
  calls.length = 0;
  const e = key('Backspace', { key: 'Backspace', shiftKey: true });
  controller.keyDown(e);
  assert.equal(e.prevented, true);
  assert.deepEqual([...calls].sort(), ['allOff', 'latch false', 'stopPattern']);
  controller.keyUp(key('KeyZ')); // forgotten: no stray note off
  assert.equal(calls.length, 3);
});

test('Backspace alone is not Panic', () => {
  const { controller } = setup();
  controller.keyDown(key('Backspace', { key: 'Backspace' }));
  assert.deepEqual(calls, []);
});

test('Panic does not touch Latch when it is already off', () => {
  const { controller } = setup();
  controller.panic();
  assert.deepEqual([...calls].sort(), ['allOff', 'stopPattern']);
});

test('focus loss releases computer-keyboard notes only', () => {
  const { controller, hold } = setup();
  controller.keyDown(key('KeyZ'));
  hold.keyDown('pointer:1', 60, 100);
  hold.keyDown('midi:x:62', 62, 100);
  calls.length = 0;
  controller.focusLost();
  assert.deepEqual(calls, ['off 48']);
});

test('switching to a text field is a focus loss; moving between note targets is not', () => {
  const { controller } = setup();
  assert.equal(controller.keysGoTo(body), 'notes');
  assert.equal(controller.keysGoTo(textInput), 'typing');
  controller.keyDown(key('KeyZ'));
  controller.focusMoved(tabbedSlider);
  assert.deepEqual(calls, ['on 48 100']);
  controller.focusMoved(textInput);
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('a key up still releases its note when focus is in a text field by then', () => {
  const { controller } = setup();
  controller.keyDown(key('KeyZ'));
  controller.keyUp(key('KeyZ', { target: textInput }));
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('← and → step through the Library; a control reached with Tab keeps them, and a text field types them', () => {
  const { controller } = setup();
  const left = key('ArrowLeft');
  controller.keyDown(left);
  controller.keyDown(key('ArrowRight'));
  assert.deepEqual(calls, ['step -1', 'step 1']);
  assert.equal(left.prevented, true);
  calls.length = 0;
  controller.keyDown(key('ArrowLeft', { target: tabbedSlider }));
  controller.keyDown(key('ArrowLeft', { target: textInput }));
  controller.keyDown(key('ArrowLeft', { shiftKey: true }));
  assert.deepEqual(calls, []);
});

test('- switches the mode once per press, and never releases a held note', () => {
  const { controller } = setup();
  controller.keyDown(key('KeyZ'));
  const minus = key('Minus');
  controller.keyDown(minus);
  controller.keyDown(key('Minus', { repeat: true }));
  assert.deepEqual(calls, ['on 48 100', 'mode']);
  assert.equal(minus.prevented, true);
});

test('while the Prompt sheet is open keys type: no notes and no shortcuts, even on a control that is not a text field', () => {
  let open = true;
  const { controller } = setup({ sheet: () => open });
  const z = key('KeyZ');
  for (const e of [z, key('Space'), key('Minus'), key('ArrowRight'), key('Digit1'), key('Backspace', { shiftKey: true })]) controller.keyDown(e);
  assert.deepEqual(calls, []);
  assert.equal(z.prevented, false);
  assert.equal(controller.keysGoTo(body), 'typing');
  open = false;
  assert.equal(controller.keysGoTo(body), 'notes');
  controller.keyDown(key('KeyZ'));
  assert.deepEqual(calls, ['on 48 100']);
});

test('opening the Prompt sheet releases the notes the computer keyboard holds: their key up will not play', () => {
  let open = false;
  const { controller } = setup({ sheet: () => open });
  controller.keyDown(key('KeyZ'));
  open = true;
  controller.focusMoved(body);
  assert.deepEqual(calls, ['on 48 100', 'off 48']);
});

test('without computer keys (the Plugin) no key plays, acts or is held back from its default', () => {
  const { controller } = setup({ computerKeys: false });
  const events = [key('KeyZ'), key('KeyQ'), key('Space'), key('Enter'), key('Digit1'), key('Minus'), key('ArrowLeft'), key('ArrowUp'), key('KeyZ', { key: 'z', ctrlKey: true }), key('Backspace', { shiftKey: true })];
  for (const e of events) {
    controller.keyDown(e);
    controller.keyUp(e);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(events.filter((e) => e.prevented), []);
});

test('without computer keys, Esc still leaves a text field', () => {
  const { controller } = setup({ computerKeys: false });
  controller.keyDown(key('Escape', { target: textInput }));
  assert.deepEqual(calls, ['blur']);
});
