<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { FLOOR_DB, levelFraction, levelsOf } from '../../state/audioAnalysis.ts';
  import { frames } from './frames.ts';
  import type { Draw } from './frames.ts';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const samples = new Float32Array(tap.size);
  // The bar is the RMS level, the line the peak. The peak in dB is also the meter's value.
  const draw: Draw = (context, width, height, canvas) => {
    const { peak, rms } = tap.waveform(samples) ? levelsOf(samples) : { peak: FLOOR_DB, rms: FLOOR_DB };
    context.fillStyle = peak > -1 ? '#ff8d8d' : peak > -9 ? '#e6b54f' : '#7fd1ae';
    context.fillRect(0, 0, width * levelFraction(rms), height);
    if (peak > FLOOR_DB) context.fillRect(Math.min(width - 2, width * levelFraction(peak)), 0, 2, height);
    const value = String(Math.min(0, Math.round(peak)));
    canvas.setAttribute('aria-valuenow', value);
    // Written by frames only, never by the markup: it says what was actually drawn.
    canvas.dataset.level = value;
  };
</script>

<!-- svelte-ignore a11y_no_interactive_element_to_noninteractive_role: a canvas is not interactive, and the role names what it draws -->
<canvas use:frames={draw} role="meter" aria-label={t(m.viz_level)} aria-valuemin={FLOOR_DB} aria-valuemax="0" aria-valuenow={FLOOR_DB} data-testid="level-meter"></canvas>

<style>
  canvas {
    display: block;
    width: 100%;
    height: var(--meter-height);
    background: #0f1116;
    border-radius: 3px;
  }
</style>
