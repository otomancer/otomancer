import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToasts } from '../src/state/toasts.ts';

test('a toast is listed until its time is up, then goes; dismiss removes it early', () => {
  const timers: (() => void)[] = [];
  const toasts = createToasts({ setTimer: (fn) => void timers.push(fn) });
  const seen: string[][] = [];
  toasts.subscribe((list) => seen.push(list.map((t) => t.text)));
  const a = toasts.show('one');
  toasts.show('two');
  assert.deepEqual(seen.at(-1), ['one', 'two']);
  toasts.dismiss(a);
  assert.deepEqual(seen.at(-1), ['two']);
  timers[1]!();
  assert.deepEqual(seen.at(-1), []);
  timers[0]!(); // the dismissed one's timer fires later: nothing breaks
  assert.deepEqual(seen.at(-1), []);
});
