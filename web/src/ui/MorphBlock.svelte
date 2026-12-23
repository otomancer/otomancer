<script lang="ts">
  import type { MorphState } from '../state/morph.ts';
  import type { RailItem } from '../library/entry.ts';
  import { visibleItems } from '../library/browse.ts';
  import { coverOf } from '../state/cover.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import Cover from './Cover.svelte';
  import ThreadTurn from './ThreadTurn.svelte';
  import type { Turn } from '../state/generation.ts';
  import type { Draft } from './draft.ts';

  // Perform mode's Morph block (docs/ui.md, Perform mode): ON/OFF, pad A, the crossfader, pad B with its picker (Library
  // or "describe B…"), Capture and Leave.
  let {
    morph,
    patchName,
    items,
    onengage,
    onposition,
    oncapture,
    onleave,
    onuseb,
    ongenerate,
    generationOff,
    running,
    bTurn,
    onsettings,
    onselect,
    onretry,
    ontextonly,
    draft = $bindable(),
    pickerOpen = $bindable(),
    midi = null,
    onlearn = () => {},
  }: {
    morph: MorphState;
    /** The current Patch's name: what A will be. */
    patchName: string;
    items: readonly RailItem[];
    onengage: () => void;
    onposition: (position: number) => void;
    oncapture: () => void;
    onleave: () => void;
    onuseb: (id: string) => void;
    /** Generation while Morph is engaged targets B. */
    ongenerate: (prompt: string) => void;
    generationOff: 'nokey' | 'nomodel' | null;
    /** A Generation is under way. */
    running: boolean;
    /** The latest Generation, when it was for B: shown here until it succeeds. */
    bTurn: Turn | null;
    onsettings: () => void;
    onselect: (turnId: string, index: number) => void;
    onretry: (turnId: string, index?: number) => void;
    /** Generates B again from the Prompt alone: offered when a model refuses the image. */
    ontextonly?: (turn: Turn) => void;
    draft: Draft;
    pickerOpen: boolean;
    midi?: { readonly cc: number | null; readonly learning: boolean; readonly ghost: number | null } | null;
    onlearn?: (on: boolean) => void;
  } = $props();

  let query = $state('');
  const choices = $derived(pickerOpen ? visibleItems(items, 'all', query) : []);
  const nameA = $derived(morph.a?.name ?? patchName);
  const canGenerate = $derived(generationOff === null && !running);
  const percent = $derived(Math.round(morph.position * 100));
  $effect(() => {
    if (!morph.engaged) pickerOpen = false;
  });

  function pick(id: string) {
    onuseb(id);
    pickerOpen = false;
  }
  function describe() {
    if (!canGenerate || draft.describeB.trim() === '') return;
    ongenerate(draft.describeB);
    draft.describeB = '';
    pickerOpen = false;
  }
  // The pad truncates its text with an ellipsis, so the full text is also its tooltip: the Patch's name once B is chosen, the label until then.
  const padBLabel = $derived(morph.b ? t(m.morph_b, { name: morph.b.name }) : morph.engaged ? t(m.morph_pad_b_choose) : t(m.morph_b_none));
</script>

<section class="block" data-testid="morph-block">
  <header>
    <h3>{t(m.morph_title)}</h3>
    <button type="button" data-testid="morph-toggle" aria-pressed={morph.engaged} aria-label={t(m.morph_title)} disabled={morph.busy} onclick={() => (morph.engaged ? onleave() : onengage())}
      >{morph.engaged ? t(m.morph_on) : t(m.morph_off)}</button
    >
  </header>
  <div class="row">
    <div class="pad" data-testid="morph-pad-a" class:lit={morph.engaged && morph.position < 0.5} title={nameA}>
      <span>{t(m.morph_a, { name: nameA })}</span>
    </div>
    <div class="fader">
      <div class="slider">
        <input
          type="range"
          min="0"
          max="1"
          step="0.001"
          data-testid="morph-position"
          aria-label={t(m.morph_position_label)}
          disabled={!morph.engaged || morph.b === null}
          value={morph.position}
          oninput={(e) => onposition(e.currentTarget.valueAsNumber)}
        />
        {#if midi?.ghost != null}
          <span class="ghost" data-testid="morph-ghost" title={t(m.midi_ghost_label)} style:--at={midi.ghost}></span>
        {/if}
      </div>
      <output data-testid="morph-percent">{t(m.morph_position_value, { percent: fmt.number(percent, { maximumFractionDigits: 0 }) })}</output>
      <div class="actions">
        <button type="button" data-testid="morph-capture" title={t(m.morph_capture_title)} disabled={!morph.engaged || morph.b === null || morph.busy} onclick={oncapture}>{t(m.morph_capture)}</button>
        <button type="button" data-testid="morph-leave" title={t(m.morph_leave_title)} disabled={!morph.engaged || morph.busy} onclick={onleave}>{t(m.morph_leave)}</button>
        {#if midi}
          <button
            type="button"
            class:pulse={midi.learning}
            data-testid="morph-learn"
            aria-pressed={midi.learning}
            aria-label={t(m.midi_learn_label, { name: t(m.morph_position_label) })}
            onclick={() => onlearn(!midi.learning)}>{midi.learning ? t(m.midi_learn_armed) : t(m.midi_learn)}</button
          >
          {#if midi.cc != null}<span class="cc" data-testid="morph-cc">{t(m.midi_cc, { cc: midi.cc })}</span>{/if}
        {/if}
      </div>
    </div>
    <button
      type="button"
      class="pad"
      class:lit={morph.engaged && morph.position >= 0.5}
      class:empty={morph.b === null}
      data-testid="morph-pad-b"
      disabled={!morph.engaged}
      aria-expanded={pickerOpen}
      title={morph.b?.name ?? padBLabel}
      onclick={() => (pickerOpen = !pickerOpen)}
    >
      <span>{padBLabel}</span>
    </button>
  </div>
  {#if morph.engaged && bTurn && bTurn.status !== 'done'}
    <div class="turn-b">
      <ThreadTurn pads turn={bTurn} {onsettings} onselect={(i) => onselect(bTurn.id, i)} onretry={(i) => onretry(bTurn.id, i)} ontextonly={ontextonly && (() => ontextonly(bTurn))} />
    </div>
  {/if}
  {#if morph.error}<p class="error" role="alert">{t(m.morph_error, { reason: morph.error })}</p>{/if}
  {#if pickerOpen}
    <div class="picker" role="dialog" aria-label={t(m.morph_picker_title)} data-testid="morph-picker">
      <header>
        <h3>{t(m.morph_picker_title)}</h3>
        <button type="button" data-testid="morph-picker-close" onclick={() => (pickerOpen = false)}>{t(m.morph_picker_close)}</button>
      </header>
      <form onsubmit={(e) => (e.preventDefault(), describe())}>
        <input type="text" data-testid="morph-describe" aria-label={t(m.morph_picker_describe)} placeholder={t(m.morph_picker_describe)} bind:value={draft.describeB} />
        <button type="submit" data-testid="morph-generate" disabled={!canGenerate || draft.describeB.trim() === ''}>{t(m.composer_generate_b)}</button>
      </form>
      {#if generationOff !== null}
        <p class="off" data-testid="morph-off-reason">
          {generationOff === 'nokey' ? t(m.composer_nokey) : t(m.composer_nomodel)}
          <button type="button" onclick={onsettings}>{generationOff === 'nokey' ? t(m.nokey_add) : t(m.nomodel_choose)}</button>
        </p>
      {/if}
      <input type="search" data-testid="morph-search" aria-label={t(m.rail_search)} placeholder={t(m.rail_search_placeholder)} bind:value={query} />
      <ul>
        {#each choices as item (item.id)}
          <li>
            <button type="button" data-testid="morph-choice" data-id={item.id} title={item.name} onclick={() => pick(item.id)}>
              <span class="thumb"><Cover cover={coverOf(item.patch)} /></span><span class="name">{item.name}</span>
            </button>
          </li>
        {:else}
          <li class="none">{t(m.rail_empty)}</li>
        {/each}
      </ul>
    </div>
  {/if}
</section>

<style>
  .block {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
  }
  header {
    display: flex;
    gap: 0.6rem;
    align-items: center;
    justify-content: space-between;
  }
  h3 {
    margin: 0;
    font-size: 0.95rem;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 2fr) minmax(0, 1fr);
    gap: 0.6rem;
    align-items: stretch;
  }
  .pad {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    min-height: 5rem;
    padding: 0.4rem;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
  }
  .pad span,
  .name {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .pad.lit {
    border-color: #7fd1ae;
  }
  .pad.empty {
    border-style: dashed;
  }
  .fader {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4rem;
    min-width: 0;
  }
  .slider {
    position: relative;
    width: 100%;
  }
  .slider input {
    width: 100%;
    height: 2rem;
  }
  .ghost {
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(var(--at) * 100%);
    width: 2px;
    background: #e6b54f;
    pointer-events: none;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    justify-content: center;
    align-items: center;
  }
  button,
  input[type='text'],
  input[type='search'] {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.6rem;
    font: inherit;
  }
  button[aria-pressed='true'] {
    border-color: #7fd1ae;
    color: #7fd1ae;
  }
  button:disabled {
    opacity: 0.4;
  }
  .pulse {
    outline: 2px solid #e6b54f;
  }
  .cc,
  .none {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .error {
    margin: 0;
    color: #ff8d8d;
  }
  /* One Variation for B: the pad takes the block's width. */
  .block .turn-b :global(.pads .cards) {
    grid-template-columns: minmax(0, 1fr);
  }
  .off {
    margin: 0;
    font-size: 0.85rem;
    color: #e6b54f;
  }
  .picker {
    position: absolute;
    z-index: 5;
    top: 100%;
    right: 0;
    width: min(24rem, 100%);
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    padding: 0.6rem;
    background: #181b23;
    border: 1px solid #47506a;
    border-radius: 6px;
  }
  form {
    display: flex;
    gap: 0.4rem;
  }
  form input {
    flex: 1;
    min-width: 0;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    max-height: 16rem;
    overflow: auto;
  }
  li button {
    display: flex;
    gap: 0.5rem;
    align-items: center;
    width: 100%;
    text-align: left;
  }
  .thumb {
    flex: 0 0 2rem;
  }
</style>
