<script lang="ts">
  import * as m from '../../paraglide/messages.js';
  import { fmt, t } from '../../i18n/i18n.svelte.ts';
  import type { AudioTap } from '../../engine/engineHost.ts';
  import { FLOOR_DB, levelFraction, levelsOf } from '../../state/audioAnalysis.ts';
  import VizCanvas from './VizCanvas.svelte';
  import type { Draw } from './VizCanvas.svelte';

  let { tap }: { tap: AudioTap } = $props();

  // svelte-ignore state_referenced_locally: the tap never changes for the life of the app
  const left = new Float32Array(tap.waveformLength);
  // svelte-ignore state_referenced_locally
  const right = new Float32Array(tap.waveformLength);
  const valueText = (db: number) => t(m.viz_level_db, { db: fmt.number(db) });
  /** Only a change is written: a screen reader may announce every write. */
  const set = (element: Element, name: string, value: string) => {
    if (element.getAttribute(name) !== value) element.setAttribute(name, value);
  };

  // The bar is the RMS level, the line the peak, each of the louder channel. The peak in dB is the meter's value.
  const draw: Draw = (context, width, height, canvas) => {
    const { peak, rms } = tap.channelWaveform(0, left) && tap.channelWaveform(1, right) ? levelsOf(left, right) : { peak: FLOOR_DB, rms: FLOOR_DB };
    context.fillStyle = peak > -1 ? '#ff8d8d' : peak > -9 ? '#e6b54f' : '#7fd1ae';
    context.fillRect(0, 0, width * levelFraction(rms), height);
    if (peak > FLOOR_DB) context.fillRect(Math.min(width - 2, width * levelFraction(peak)), 0, 2, height);
    const value = Math.min(0, Math.round(peak));
    set(canvas, 'aria-valuenow', String(value));
    set(canvas, 'aria-valuetext', valueText(value));
    // Written by frames only, never by the markup: it says what was actually drawn.
    set(canvas, 'data-level', String(value));
    return peak > FLOOR_DB;
  };
</script>

<VizCanvas {draw} height="var(--meter-height)" role="meter" aria-label={t(m.viz_level)} aria-valuemin={FLOOR_DB} aria-valuemax={0} aria-valuenow={FLOOR_DB} aria-valuetext={valueText(FLOOR_DB)} data-testid="level-meter" />
