<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { scopeStart } from '../../state/audioAnalysis.ts';
  import { frames } from './frames.ts';
  import type { Draw } from './frames.ts';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const samples = new Float32Array(tap.size);
  const draw: Draw = (context, width, height) => {
    if (!tap.waveform(samples)) samples.fill(0);
    // Half the window is shown; the other half is room to find the trigger.
    const length = samples.length / 2;
    const start = scopeStart(samples, length);
    context.beginPath();
    for (let i = 0; i < length; i++) {
      const x = (i / (length - 1)) * width;
      const y = height / 2 - Math.min(1, Math.max(-1, samples[start + i]!)) * (height / 2 - 1);
      if (i === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.strokeStyle = '#7fd1ae';
    context.lineWidth = 1.5 * window.devicePixelRatio;
    context.stroke();
  };
</script>

<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role: a canvas is not interactive, and the role names what it draws -->
<canvas use:frames={draw} role="img" aria-label={t(m.viz_scope)} data-testid="scope"></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    height: var(--scope-height);
    background: #0f1116;
    border-radius: 4px;
  }
</style>
