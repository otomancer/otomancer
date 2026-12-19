import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPickup } from '../src/state/pickup.ts';

test('the controller is ignored until it crosses the target value, then drives it', () => {
  const p = createPickup();
  assert.deepEqual(p.receive(0, 0.1, 0.5), { apply: null });
  assert.deepEqual(p.receive(0, 0.3, 0.5), { apply: null });
  assert.deepEqual(p.receive(0, 0.6, 0.5), { apply: 0.6 }); // crossed from below
  assert.deepEqual(p.receive(0, 0.2, 0.6), { apply: 0.2 }); // now direct
});

test('crossing from above works too, and landing exactly on the value picks up', () => {
  const p = createPickup();
  p.receive(0, 0.9, 0.5);
  assert.deepEqual(p.receive(0, 0.4, 0.5), { apply: 0.4 });
  const q = createPickup();
  q.receive(1, 0.1, 0.5);
  assert.deepEqual(q.receive(1, 0.5, 0.5), { apply: 0.5 });
});

test('the first message picks up only if it already equals the target', () => {
  assert.deepEqual(createPickup().receive(0, 0.5, 0.5), { apply: 0.5 });
  assert.deepEqual(createPickup().receive(0, 0.8, 0.5), { apply: null });
});

test('the ghost marks the controller while it has not picked up, and is gone after', () => {
  const p = createPickup();
  assert.equal(p.ghost(0, 0.5), null); // nothing received yet
  p.receive(0, 0.1, 0.5);
  assert.equal(p.ghost(0, 0.5), 0.1);
  p.receive(0, 0.7, 0.5);
  assert.equal(p.ghost(0, 0.7), null);
});

test('a change by any other means (Patch load, undo, mouse) re-arms pickup, with the ghost at the controller', () => {
  const p = createPickup();
  p.receive(0, 0.2, 0.5);
  p.receive(0, 0.6, 0.5); // picked up, drives to 0.6
  assert.deepEqual(p.receive(0, 0.65, 0.6), { apply: 0.65 });
  // the mouse moves the knob to 0.1: the controller at 0.65 is ignored until it crosses 0.1
  assert.equal(p.ghost(0, 0.1), 0.65);
  assert.deepEqual(p.receive(0, 0.7, 0.1), { apply: null });
  assert.deepEqual(p.receive(0, 0.05, 0.1), { apply: 0.05 });
});

test('targets are independent', () => {
  const p = createPickup();
  p.receive(0, 0.1, 0.5);
  p.receive(0, 0.9, 0.5);
  assert.deepEqual(p.receive(1, 0.1, 0.5), { apply: null });
});

test('seen() records the controller position without driving, as learning does', () => {
  const p = createPickup();
  p.seen(2, 0.3);
  assert.equal(p.ghost(2, 0.5), 0.3);
  assert.deepEqual(p.receive(2, 0.6, 0.5), { apply: 0.6 });
});

test('forget() clears a target, as unbinding or rebinding does', () => {
  const p = createPickup();
  p.receive(0, 0.2, 0.5);
  p.forget(0);
  assert.equal(p.ghost(0, 0.5), null);
});
