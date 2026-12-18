const SOFTEST = 20;
const HARDEST = 127;

/** MIDI velocity for a click `y` pixels down a key that is `height` pixels tall: low on the key is harder. */
export function velocityFromClick(y: number, height: number): number {
  if (!(height > 0) || Number.isNaN(y)) return HARDEST;
  const t = Math.min(1, Math.max(0, y / height));
  return Math.round(SOFTEST + (HARDEST - SOFTEST) * t);
}
