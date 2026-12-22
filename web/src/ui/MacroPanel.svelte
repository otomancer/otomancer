<script lang="ts">
  import type { PatchJson } from '@otomancer/schema';
  import type { PatchStore } from '../state/patchStore.ts';
  import { MACRO_MAX_TARGETS } from '../state/macros.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import { MACRO_COLOURS } from './macroColours.ts';

  // The four Macro knobs, the editor of the open one, and the arming banner (docs/ui.md, Generate mode, Design panel).
  let {
    store,
    patch,
    armed = null,
    notice = '',
    onarm = () => {},
    midi = null,
    onlearn = () => {},
    readOnly = false,
    perform = false,
  }: {
    /** Perform mode: large knobs, long names truncated, and no target editing (that is Generate mode's). */
    perform?: boolean;
    store: PatchStore;
    patch: PatchJson;
    /** The armed Macro, or null. */
    armed?: number | null;
    /** The last refusal, shown while armed. */
    notice?: string;
    onarm?: (index: number | null) => void;
    /** MIDI learn: null where WebMIDI is unavailable (no Learn buttons, no CC labels). */
    midi?: { readonly bindings: readonly (number | null)[]; readonly learning: number | null; readonly ghosts: readonly (number | null)[] } | null;
    /** Arms MIDI learn for a Macro, or cancels it (null). */
    onlearn?: (index: number | null) => void;
    /** Morph is engaged: Macros can be turned (one position moves both sides) but not edited or armed. */
    readOnly?: boolean;
  } = $props();

  let editing = $state<number | null>(null);
  const label = (index: number) => patch.macros[index]!.name || t(m.macro_default_name, { n: index + 1 });
  const editedMacro = $derived(editing === null || readOnly ? null : patch.macros[editing]!);
</script>

<section class="macros" class:perform data-testid="macros">
  <h3>{t(m.macros_title)}</h3>
  <div class="knobs">
    {#each patch.macros as macro, i (i)}
      <div class="knob" data-testid="macro-{i}" style:--colour={MACRO_COLOURS[i]} class:armed={armed === i}>
        <span class="name" data-testid="macro-name-{i}" title={perform ? label(i) : undefined}>{label(i)}</span>
        <div class="slider" class:dial={perform}>
          {#if perform}
            <!-- The knob's face; the range input lies invisible on top of it, vertical, so a drag up or down turns it. -->
            <span class="face" data-testid="macro-face-{i}" aria-hidden="true" style:--arc="{270 * macro.value}deg">
              <span class="needle" style:--turn="{270 * macro.value - 135}deg"></span>
              {#if midi?.ghosts[i] != null}
                <span class="needle ghost-needle" data-testid="macro-ghost-{i}" style:--turn="{270 * midi.ghosts[i]! - 135}deg"></span>
              {/if}
            </span>
          {/if}
          <input
            type="range"
            min="0"
            max="1"
            step="0.001"
            aria-label={t(m.macro_knob_label, { name: label(i) })}
            data-testid="macro-knob-{i}"
            title={perform && midi?.ghosts[i] != null ? t(m.midi_ghost_label) : undefined}
            value={macro.value}
            oninput={(e) => store.setMacroPosition(i, e.currentTarget.valueAsNumber)}
          />
          {#if !perform && midi?.ghosts[i] != null}
            <span class="ghost" data-testid="macro-ghost-{i}" title={t(m.midi_ghost_label)} style:--at={midi.ghosts[i]}></span>
          {/if}
        </div>
        {#if !perform}
          <span class="buttons">
            <button
              type="button"
              data-testid="macro-edit-{i}"
              aria-pressed={editing === i}
              disabled={readOnly}
              aria-label={t(m.macro_edit_label, { name: label(i) })}
              onclick={() => (editing = editing === i ? null : i)}>{t(m.macro_edit)}</button
            >
            <button
              type="button"
              data-testid="macro-assign-{i}"
              aria-pressed={armed === i}
              disabled={readOnly}
              aria-label={t(m.macro_assign_label, { name: label(i) })}
              title={t(m.macro_assign)}
              onclick={() => onarm(armed === i ? null : i)}>🎯</button
            >
          </span>
        {/if}
        {#if midi}
          <span class="midi">
            <button
              type="button"
              class="learn"
              class:pulse={midi.learning === i}
              data-testid="macro-learn-{i}"
              aria-pressed={midi.learning === i}
              aria-label={t(m.midi_learn_label, { name: label(i) })}
              onclick={() => onlearn(midi.learning === i ? null : i)}>{midi.learning === i ? t(m.midi_learn_armed) : t(m.midi_learn)}</button
            >
            {#if midi.bindings[i] != null}
              <span class="cc" data-testid="macro-cc-{i}">{t(m.midi_cc, { cc: midi.bindings[i] })}</span>
            {/if}
          </span>
        {/if}
      </div>
    {/each}
  </div>

  {#if armed !== null}
    <div class="banner" data-testid="macro-armed-banner" style:--colour={MACRO_COLOURS[armed]} role="status">
      <span>{t(m.macro_armed_banner, { name: label(armed) })}</span>
      {#if notice}<strong data-testid="macro-notice">{notice}</strong>{/if}
      <button type="button" data-testid="macro-done" onclick={() => onarm(null)}>{t(m.macro_done)}</button>
    </div>
  {/if}

  {#if editing !== null && editedMacro}
    {@const index = editing}
    <div class="editor" data-testid="macro-editor" style:--colour={MACRO_COLOURS[index]}>
      <div class="head">
        <input
          type="text"
          data-testid="macro-rename"
          aria-label={t(m.macro_name_label)}
          placeholder={t(m.macro_name_placeholder, { n: index + 1 })}
          value={editedMacro.name}
          oninput={(e) => store.renameMacro(index, e.currentTarget.value)}
          onchange={() => store.endGesture()}
        />
        <span class="count" data-testid="macro-target-count">{t(m.macro_targets_count, { count: editedMacro.targets.length, max: MACRO_MAX_TARGETS })}</span>
        <button type="button" onclick={() => (editing = null)}>{t(m.macro_close)}</button>
      </div>
      {#each editedMacro.targets as target (target.param)}
        <div class="target" data-testid="macro-target" data-param={target.param}>
          <code>{target.param}</code>
          <input
            type="range"
            min="-100"
            max="100"
            step="1"
            aria-label={t(m.macro_amount_label, { param: target.param })}
            value={target.amount}
            oninput={(e) => store.setMacroTargetAmount(index, target.param, e.currentTarget.valueAsNumber)}
            onchange={() => store.endGesture()}
          />
          <span class="amount">{fmt.number(target.amount, { maximumFractionDigits: 1, signDisplay: 'exceptZero' })} %</span>
          <button
            type="button"
            aria-label={t(m.macro_remove_label, { param: target.param })}
            onclick={() => store.removeMacroTarget(index, target.param)}>{t(m.macro_remove)}</button
          >
        </div>
      {:else}
        <p class="empty">{t(m.macro_no_targets)}</p>
      {/each}
    </div>
  {/if}
</section>

<style>
  h3 {
    margin: 0 0 0.4rem;
    font-size: 0.95rem;
    font-weight: 600;
  }
  .knobs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.5rem;
  }
  .knob {
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.4rem;
    border: 1px solid #2b2f3b;
    border-top: 3px solid var(--colour);
    border-radius: 4px;
    min-width: 0;
  }
  .knob.armed {
    outline: 2px solid var(--colour);
  }
  .name {
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
  .slider {
    position: relative;
  }
  .slider input {
    width: 100%;
    box-sizing: border-box;
  }
  .ghost {
    position: absolute;
    top: 0;
    bottom: 0;
    left: calc(0.5rem + (100% - 1rem) * var(--at));
    width: 0;
    border-left: 2px dashed #e6b54f;
    pointer-events: none;
  }
  .midi {
    display: flex;
    gap: 0.4rem;
    align-items: center;
    font-size: 0.8rem;
  }
  .cc {
    color: #9aa1b2;
  }
  .pulse {
    animation: pulse 1s ease-in-out infinite;
    border-color: var(--colour);
  }
  @keyframes pulse {
    50% {
      opacity: 0.45;
    }
  }
  .perform .knob {
    padding: 0.8rem 0.6rem;
    border-top-width: 6px;
    gap: 0.7rem;
    text-align: center;
    align-items: stretch;
  }
  .perform .name {
    font-size: 1.15rem;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dial {
    width: 7rem;
    height: 7rem;
    align-self: center;
    border-radius: 50%;
  }
  .dial input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    writing-mode: vertical-lr;
    direction: rtl;
    opacity: 0;
    cursor: ns-resize;
    touch-action: none;
  }
  .dial:has(input:focus-visible) {
    outline: 2px solid var(--colour);
    outline-offset: 3px;
  }
  .face {
    position: absolute;
    inset: 0;
    /* The invisible range input under it takes every press; the needle (z-index 1) would otherwise catch the ones on the centre line. */
    pointer-events: none;
    border-radius: 50%;
    background: conic-gradient(from -135deg, var(--colour) var(--arc), #2b2f3b var(--arc) 270deg, transparent 270deg);
  }
  .face::after {
    content: '';
    position: absolute;
    inset: 0.6rem;
    border-radius: 50%;
    background: #232733;
  }
  .needle {
    position: absolute;
    z-index: 1;
    left: calc(50% - 2px);
    bottom: 50%;
    width: 4px;
    height: 2.8rem;
    background: #e6e8ee;
    border-radius: 2px;
    transform-origin: 50% 100%;
    transform: rotate(var(--turn));
  }
  .ghost-needle {
    background: transparent;
    border-left: 2px dashed #e6b54f;
  }
  .perform .midi {
    justify-content: center;
    flex-wrap: wrap;
  }
  .buttons {
    display: flex;
    gap: 0.3rem;
  }
  button,
  input[type='text'] {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.15rem 0.5rem;
  }
  button[aria-pressed='true'] {
    border-color: var(--colour);
  }
  .banner {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    margin-top: 0.5rem;
    padding: 0.4rem 0.6rem;
    border: 1px solid var(--colour);
    border-radius: 4px;
    font-size: 0.9rem;
  }
  .banner strong {
    color: #ff8d8d;
    font-weight: 500;
  }
  .editor {
    margin-top: 0.5rem;
    padding: 0.5rem;
    border: 1px solid #2b2f3b;
    border-left: 3px solid var(--colour);
    border-radius: 4px;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .head {
    display: flex;
    gap: 0.5rem;
    align-items: center;
  }
  .head input {
    flex: 1;
    min-width: 0;
  }
  .count {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .target {
    display: grid;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1.5fr) 4.5rem auto;
    gap: 0.5rem;
    align-items: center;
  }
  .target code {
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
  .amount {
    font-variant-numeric: tabular-nums;
    font-size: 0.85rem;
    text-align: right;
  }
  .empty {
    margin: 0;
    color: #9aa1b2;
    font-size: 0.85rem;
  }
</style>
