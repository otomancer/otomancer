import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyLabel, loadLayoutMap } from '../src/state/keyLabels.ts';

test('without a layout map the labels are the US ones', () => {
  assert.equal(keyLabel('KeyZ', null), 'Z');
  assert.equal(keyLabel('Digit2', null), '2');
  assert.equal(keyLabel('Comma', null), ',');
  assert.equal(keyLabel('BracketRight', null), ']');
  assert.equal(keyLabel('Slash', null), '/');
});

test('a layout map gives the label of the physical key on this keyboard', () => {
  const azerty = new Map([['KeyQ', 'a'], ['KeyZ', 'w'], ['Comma', ';']]);
  assert.equal(keyLabel('KeyQ', azerty), 'A');
  assert.equal(keyLabel('KeyZ', azerty), 'W');
  assert.equal(keyLabel('Comma', azerty), ';');
  assert.equal(keyLabel('KeyS', azerty), 'S'); // not in the map: the US label
});

test('loadLayoutMap returns null where the API does not exist or fails', async () => {
  assert.equal(await loadLayoutMap({}), null);
  assert.equal(await loadLayoutMap({ keyboard: { getLayoutMap: () => Promise.reject(new Error('blocked')) } }), null);
  const map = new Map([['KeyA', 'q']]);
  assert.equal(await loadLayoutMap({ keyboard: { getLayoutMap: async () => map } }), map);
});
