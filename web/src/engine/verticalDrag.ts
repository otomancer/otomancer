// The Plugin's window only (docs/plugin-window.md): WebKitGTK drags a vertical range input along the horizontal axis, so the Perform
// knobs would not turn with an up or down drag as they do in the web app. This drives them from the pointer's height instead.

interface Knob {
  min: string;
  max: string;
  value: string;
  matches(selector: string): boolean;
  getBoundingClientRect(): { top: number; height: number };
  setPointerCapture(id: number): void;
  dispatchEvent(event: Event): boolean;
}
interface DragEventLike {
  target: unknown;
  clientY: number;
  button: number;
  pointerId: number;
  preventDefault(): void;
}
interface Target {
  addEventListener(type: string, listener: (event: any) => void, capture?: boolean): void;
}

/** Makes every range input that matches `selector` follow vertical pointer drags: the bottom is its minimum, the top its maximum. */
export function bindVerticalDrag(target: Target, selector: string): void {
  let dragged: Knob | null = null;
  const follow = (knob: Knob, clientY: number) => {
    const { top, height } = knob.getBoundingClientRect();
    const at = Math.min(1, Math.max(0, 1 - (clientY - top) / height));
    knob.value = String(Number(knob.min) + at * (Number(knob.max) - Number(knob.min)));
    knob.dispatchEvent(new Event('input', { bubbles: true }));
  };
  target.addEventListener('pointerdown', (e: DragEventLike) => {
    const knob = e.target as Knob;
    if (e.button !== 0 || !knob.matches?.(selector)) return;
    e.preventDefault();
    knob.setPointerCapture(e.pointerId);
    dragged = knob;
    follow(knob, e.clientY);
  }, true);
  target.addEventListener('pointermove', (e: DragEventLike) => dragged && follow(dragged, e.clientY), true);
  for (const type of ['pointerup', 'pointercancel']) target.addEventListener(type, () => (dragged = null), true);
}
