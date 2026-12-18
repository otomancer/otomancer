import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isTextField, undoRedoShortcut } from '../src/state/undoShortcuts.ts';

const key = (k: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean } = {}) => ({
  key: k,
  ctrlKey: mods.ctrl ?? false,
  metaKey: mods.meta ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
});

test('Ctrl+Z and Cmd+Z undo', () => {
  assert.equal(undoRedoShortcut(key('z', { ctrl: true })), 'undo');
  assert.equal(undoRedoShortcut(key('z', { meta: true })), 'undo');
});

test('Ctrl/Cmd+Shift+Z and Ctrl+Y redo; the letter is matched by key, so Shift gives "Z"', () => {
  assert.equal(undoRedoShortcut(key('Z', { ctrl: true, shift: true })), 'redo');
  assert.equal(undoRedoShortcut(key('Z', { meta: true, shift: true })), 'redo');
  assert.equal(undoRedoShortcut(key('y', { ctrl: true })), 'redo');
});

test('other keys and combinations are not ours', () => {
  assert.equal(undoRedoShortcut(key('z')), null);
  assert.equal(undoRedoShortcut(key('y')), null);
  assert.equal(undoRedoShortcut(key('c', { ctrl: true })), null);
  assert.equal(undoRedoShortcut(key('z', { ctrl: true, alt: true })), null);
  assert.equal(undoRedoShortcut(key('y', { ctrl: true, shift: true })), null);
});

test('a key during IME composition is ignored', () => {
  assert.equal(undoRedoShortcut({ ...key('z', { ctrl: true }), isComposing: true }), null);
});

test('text fields keep the browser\'s own undo', () => {
  assert.equal(isTextField({ tagName: 'INPUT', type: 'search' }), true);
  assert.equal(isTextField({ tagName: 'INPUT', type: 'text' }), true);
  assert.equal(isTextField({ tagName: 'TEXTAREA' }), true);
  assert.equal(isTextField({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isTextField({ tagName: 'INPUT', type: 'range' }), false);
  assert.equal(isTextField({ tagName: 'INPUT', type: 'checkbox' }), false);
  assert.equal(isTextField({ tagName: 'SELECT' }), false);
  assert.equal(isTextField(null), false);
});
