<script lang="ts">
  import type { MorphState } from '../state/morph.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';

  // The Morph tab (docs/ui.md): start with A = the current Patch, B from the Library ("use as Morph B" on a rail row),
  // the position, Capture and Leave, and a summary of what glides and what switches at 50 %.
  let {
    morph,
    patchName,
    onengage,
    onposition,
    oncapture,
    onleave,
    midi = null,
    onlearn = () => {},
  }: {
    morph: MorphState;
    /** The current Patch's name, shown before Morph starts. */
    patchName: string;
    onengage: () => void;
    onposition: (position: number) => void;
    oncapture: () => void;
    onleave: () => void;
    /** MIDI learn for the Morph position: null where WebMIDI is unavailable. */
    midi?: { readonly cc: number | null; readonly learning: boolean; readonly ghost: number | null } | null;
    onlearn?: (on: boolean) => void;
  } = $props();

  const percent = $derived(Math.round(morph.position * 100));
  const summary = $derived(morph.summary);
</script>

<section class="morph" data-testid="morph-tab">
  {#if !morph.engaged}
    <p class="intro">{t(m.morph_intro)}</p>
    <p class="side">{t(m.morph_a, { name: patchName })}</p>
    <button type="button" data-testid="morph-engage" onclick={onengage}>{t(m.morph_engage)}</button>
  {:else}
    <div class="pads">
      <span class="pad" data-testid="morph-a">{t(m.morph_a, { name: morph.a?.name ?? '' })}</span>
      <span class="pad" class:empty={morph.b === null} data-testid="morph-b">{morph.b ? t(m.morph_b, { name: morph.b.name }) : t(m.morph_b_none)}</span>
    </div>
    <div class="slider">
      <input
        type="range"
        min="0"
        max="1"
        step="0.001"
        data-testid="morph-position"
        aria-label={t(m.morph_position_label)}
        disabled={morph.b === null}
        value={morph.position}
        oninput={(e) => onposition(e.currentTarget.valueAsNumber)}
      />
      {#if midi?.ghost != null}
        <span class="ghost" data-testid="morph-ghost" title={t(m.midi_ghost_label)} style:--at={midi.ghost}></span>
      {/if}
    </div>
    <output data-testid="morph-percent">{t(m.morph_position_value, { percent: fmt.number(percent, { maximumFractionDigits: 0 }) })}</output>
    {#if midi}
      <span class="midi">
        <button
          type="button"
          class="learn"
          class:pulse={midi.learning}
          data-testid="morph-learn"
          aria-pressed={midi.learning}
          aria-label={t(m.midi_learn_label, { name: t(m.morph_position_label) })}
          onclick={() => onlearn(!midi.learning)}>{midi.learning ? t(m.midi_learn_armed) : t(m.midi_learn)}</button
        >
        {#if midi.cc != null}<span class="cc" data-testid="morph-cc">{t(m.midi_cc, { cc: midi.cc })}</span>{/if}
      </span>
    {/if}
    {#if summary}
      <p class="summary" data-testid="morph-summary">
        <span data-testid="morph-glide">{t(m.morph_summary_glide, { count: summary.gliding })}</span>
        ·
        <span data-testid="morph-switch">{summary.switching.length > 0 ? t(m.morph_summary_switch, { list: summary.switching.join(', ') }) : t(m.morph_summary_switch_none)}</span>
        ·
        <span data-testid="morph-pattern">{summary.patternSwitches ? t(m.morph_summary_pattern_switches) : t(m.morph_summary_pattern_stays)}</span>
      </p>
    {/if}
    <div class="actions">
      <button type="button" data-testid="morph-capture" title={t(m.morph_capture_title)} disabled={morph.b === null || morph.busy} onclick={oncapture}>{t(m.morph_capture)}</button>
      <button type="button" data-testid="morph-leave" title={t(m.morph_leave_title)} disabled={morph.busy} onclick={onleave}>{t(m.morph_leave)}</button>
    </div>
    {#if morph.error}<p class="error" data-testid="morph-error" role="alert">{t(m.morph_error, { reason: morph.error })}</p>{/if}
  {/if}
</section>

<style>
  .morph {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }
  .intro,
  .side {
    margin: 0;
    color: #9aa1b2;
    font-size: 0.9rem;
  }
  .pads {
    display: flex;
    gap: 0.5rem;
  }
  .pad {
    flex: 1;
    padding: 0.4rem 0.6rem;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    overflow-wrap: anywhere;
  }
  .pad.empty {
    color: #9aa1b2;
    border-style: dashed;
  }
  .slider {
    position: relative;
  }
  .slider input {
    width: 100%;
  }
  .ghost {
    position: absolute;
    top: 0;
    left: calc(var(--at) * 100%);
    width: 2px;
    height: 100%;
    background: #e6b54f;
    pointer-events: none;
  }
  .summary {
    margin: 0;
    color: #9aa1b2;
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
  }
  .error {
    margin: 0;
    color: #ff8d8d;
  }
  .midi {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
    font-size: 0.85rem;
  }
  .learn.pulse {
    outline: 2px solid #e6b54f;
  }
</style>
