// The redraw schedule of the visualizations: every frame while there is something moving, and only a look now and then
// while there is not (no engine, or silence), so an idle app does not keep a core busy.

/** How long an idle view waits before it looks again: short enough that sound shows at once. */
export const IDLE_MS = 100;

export interface FrameClock {
  requestFrame(run: () => void): number;
  cancelFrame(handle: number): void;
  setTimer(run: () => void, ms: number): number;
  clearTimer(handle: number): void;
}

const browserClock: FrameClock = {
  requestFrame: (run) => requestAnimationFrame(run),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  setTimer: (run, ms) => window.setTimeout(run, ms),
  clearTimer: (handle) => window.clearTimeout(handle),
};

/** Calls `draw` on frames; it answers whether there was anything to show. Returns the stop function. */
export function frameLoop(draw: () => boolean, clock: FrameClock = browserClock): () => void {
  let frame: number | null = null;
  let timer: number | null = null;
  const request = () => (frame = clock.requestFrame(run));
  const run = () => {
    frame = null;
    if (draw()) request();
    else
      timer = clock.setTimer(() => {
        timer = null;
        request();
      }, IDLE_MS);
  };
  request();
  return () => {
    if (frame !== null) clock.cancelFrame(frame);
    if (timer !== null) clock.clearTimer(timer);
  };
}
