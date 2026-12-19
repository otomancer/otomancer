import { test } from 'node:test';
import assert from 'node:assert/strict';
import { IDLE_MS, frameLoop } from '../src/ui/viz/frameLoop.ts';

/** A clock the test steps: at most one frame or one timer is pending at a time. */
function fakeClock() {
  let frame: (() => void) | null = null;
  let timer: { run: () => void; ms: number } | null = null;
  const take = <T,>(v: T | null): T => {
    assert.ok(v, 'nothing was scheduled');
    return v;
  };
  return {
    clock: {
      requestFrame: (run: () => void) => ((frame = run), 1),
      cancelFrame: () => void (frame = null),
      setTimer: (run: () => void, ms: number) => ((timer = { run, ms }), 2),
      clearTimer: () => void (timer = null),
    },
    pending: () => (frame ? 'frame' : timer ? 'timer' : 'nothing'),
    frame() {
      const run = take(frame);
      frame = null;
      run();
    },
    timer() {
      const due = take(timer);
      timer = null;
      assert.equal(due.ms, IDLE_MS);
      due.run();
    },
  };
}

test('while there is something to show, every frame is drawn', () => {
  const clock = fakeClock();
  let drawn = 0;
  frameLoop(() => (drawn++, true), clock.clock);
  clock.frame();
  clock.frame();
  assert.equal(drawn, 2);
  assert.equal(clock.pending(), 'frame');
});

test('while idle it only looks again after a pause, and runs at full rate as soon as there is sound', () => {
  const clock = fakeClock();
  let sounding = false;
  frameLoop(() => sounding, clock.clock);
  clock.frame();
  assert.equal(clock.pending(), 'timer');
  clock.timer();
  clock.frame();
  assert.equal(clock.pending(), 'timer');
  sounding = true;
  clock.timer();
  clock.frame();
  assert.equal(clock.pending(), 'frame');
  assert.ok(IDLE_MS <= 100, 'sound must show promptly');
});

test('stopping cancels whatever is pending', () => {
  for (const sounding of [true, false]) {
    const clock = fakeClock();
    const stop = frameLoop(() => sounding, clock.clock);
    clock.frame();
    stop();
    assert.equal(clock.pending(), 'nothing');
  }
});
