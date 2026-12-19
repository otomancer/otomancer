<script lang="ts" module>
  /** Draws into a canvas of `width` x `height` device pixels; answers whether there was anything to show. */
  export type Draw = (context: CanvasRenderingContext2D, width: number, height: number, canvas: HTMLCanvasElement) => boolean;
</script>

<script lang="ts">
  import type { HTMLCanvasAttributes } from 'svelte/elements';
  import { frameLoop } from './frameLoop.ts';

  // The canvas the visualizations share. It is redrawn at the resolution of the box CSS gives it, so the same component
  // is sharp at the Generate-mode and the Perform-mode sizes.
  // The height is set through CSSOM (`style:`): the CSP blocks a `style` attribute.
  let { draw, height: cssHeight, ...attributes }: { draw: Draw; height: string } & Omit<HTMLCanvasAttributes, 'height'> = $props();

  function frames(canvas: HTMLCanvasElement) {
    const context = canvas.getContext('2d');
    const stop = frameLoop(() => {
      const width = Math.round(canvas.clientWidth * window.devicePixelRatio);
      const height = Math.round(canvas.clientHeight * window.devicePixelRatio);
      if (!context || width === 0 || height === 0) return false;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.clearRect(0, 0, width, height);
      return draw(context, width, height, canvas);
    });
    return { destroy: stop };
  }
</script>

<canvas use:frames style:height={cssHeight} {...attributes}></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    background: #0f1116;
    border-radius: 4px;
  }
</style>
