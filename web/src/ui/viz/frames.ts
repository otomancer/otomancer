// A Svelte action for a canvas that is redrawn every frame at the resolution of the box CSS gives it, so the same
// component is sharp at the Generate-mode and the Perform-mode sizes.

export type Draw = (context: CanvasRenderingContext2D, width: number, height: number, canvas: HTMLCanvasElement) => void;

export function frames(canvas: HTMLCanvasElement, draw: Draw): { destroy(): void } {
  const context = canvas.getContext('2d');
  let handle = 0;
  const frame = () => {
    handle = requestAnimationFrame(frame);
    const width = Math.round(canvas.clientWidth * window.devicePixelRatio);
    const height = Math.round(canvas.clientHeight * window.devicePixelRatio);
    if (!context || width === 0 || height === 0) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    context.clearRect(0, 0, width, height);
    draw(context, width, height, canvas);
  };
  handle = requestAnimationFrame(frame);
  return { destroy: () => cancelAnimationFrame(handle) };
}
