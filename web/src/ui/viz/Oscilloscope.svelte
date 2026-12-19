<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { scopeStart } from '../../state/audioAnalysis.ts';
  import VizCanvas from './VizCanvas.svelte';
  import type { Draw } from './VizCanvas.svelte';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const samples = new Float32Array(tap.waveformLength);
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
    // Under about a thousandth of full scale the trace is a flat line.
    return samples.some((s) => Math.abs(s) > 0.001);
  };
</script>

<VizCanvas {draw} height="var(--scope-height)" role="img" aria-label={t(m.viz_scope)} data-testid="scope" />
