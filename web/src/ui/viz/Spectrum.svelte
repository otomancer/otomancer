<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { spectrumBars } from '../../state/audioAnalysis.ts';
  import VizCanvas from './VizCanvas.svelte';
  import type { Draw } from './VizCanvas.svelte';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const bins = new Float32Array(tap.waveformLength / 2);
  const draw: Draw = (context, width, height) => {
    if (!tap.spectrum(bins)) return false;
    // One bar per 6 CSS pixels or so: more of them in the larger size.
    const count = Math.max(16, Math.min(96, Math.floor(width / (6 * window.devicePixelRatio))));
    context.fillStyle = '#6aa3e0';
    const bars = spectrumBars(bins, tap.sampleRate, count);
    bars.forEach((value, i) => {
      context.fillRect((i * width) / count, height * (1 - value), Math.max(1, width / count - 1), height * value);
    });
    return bars.some((value) => value > 0);
  };
</script>

<VizCanvas {draw} height="var(--spectrum-height)" role="img" aria-label={t(m.viz_spectrum)} data-testid="spectrum" />
