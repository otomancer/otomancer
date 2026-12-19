import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeLayer } from '../src/state/escLayers.ts';

test('Esc closes the innermost layer: text field, then armed MIDI learn, then armed Macro', () => {
  assert.equal(escapeLayer({ textField: true, learning: true, macroArmed: true }), 'text');
  assert.equal(escapeLayer({ textField: false, learning: true, macroArmed: true }), 'learn');
  assert.equal(escapeLayer({ textField: false, learning: false, macroArmed: true }), 'macro');
  assert.equal(escapeLayer({ textField: false, learning: false, macroArmed: false }), null);
});

test('the Prompt sheet is the innermost layer, closing even from its own text field', () => {
  assert.equal(escapeLayer({ sheet: true, textField: true, learning: true, macroArmed: true }), 'sheet');
});
