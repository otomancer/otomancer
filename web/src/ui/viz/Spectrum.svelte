<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { spectrumBars } from '../../state/audioAnalysis.ts';
  import { frames } from './frames.ts';
  import type { Draw } from './frames.ts';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const bins = new Float32Array(tap.size / 2);
  const draw: Draw = (context, width, height) => {
    if (!tap.spectrum(bins)) return;
    // One bar per 6 CSS pixels or so: more of them in the larger size.
    const count = Math.max(16, Math.min(96, Math.floor(width / (6 * window.devicePixelRatio))));
    context.fillStyle = '#6aa3e0';
    spectrumBars(bins, tap.sampleRate, count).forEach((value, i) => {
      context.fillRect((i * width) / count, height * (1 - value), Math.max(1, width / count - 1), height * value);
    });
  };
</script>

<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role: a canvas is not interactive, and the role names what it draws -->
<canvas use:frames={draw} role="img" aria-label={t(m.viz_spectrum)} data-testid="spectrum"></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    height: var(--spectrum-height);
    background: #0f1116;
    border-radius: 4px;
  }
</style>
