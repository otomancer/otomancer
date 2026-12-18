<script lang="ts">
  import type { PatchJson } from '@llm-synth/schema';
  import type { PatchStore } from '../state/patchStore.ts';
  import { MACRO_MAX_TARGETS } from '../state/macros.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import { MACRO_COLOURS } from './macroColours.ts';

  // The four Macro knobs, the editor of the open one, and the arming banner (docs/ui.md, Generate mode, Design panel).
  let {
    store,
    patch,
    armed,
    notice,
    onarm,
  }: {
    store: PatchStore;
    patch: PatchJson;
    /** The armed Macro, or null. */
    armed: number | null;
    /** The last refusal, shown while armed. */
    notice: string;
    onarm: (index: number | null) => void;
  } = $props();

  let editing = $state<number | null>(null);
  const label = (index: number) => patch.macros[index]!.name || t(m.macro_default_name, { n: index + 1 });
  const editedMacro = $derived(editing === null ? null : patch.macros[editing]!);
</script>

<section class="macros" data-testid="macros">
  <h3>{t(m.macros_title)}</h3>
  <div class="knobs">
    {#each patch.macros as macro, i (i)}
      <div class="knob" data-testid="macro-{i}" style:--colour={MACRO_COLOURS[i]} class:armed={armed === i}>
        <span class="name" data-testid="macro-name-{i}">{label(i)}</span>
        <input
          type="range"
          min="0"
          max="1"
          step="0.001"
          aria-label={t(m.macro_knob_label, { name: label(i) })}
          data-testid="macro-knob-{i}"
          value={macro.value}
          oninput={(e) => store.setMacroPosition(i, e.currentTarget.valueAsNumber)}
        />
        <span class="buttons">
          <button
            type="button"
            data-testid="macro-edit-{i}"
            aria-pressed={editing === i}
            aria-label={t(m.macro_edit_label, { name: label(i) })}
            onclick={() => (editing = editing === i ? null : i)}>{t(m.macro_edit)}</button
          >
          <button
            type="button"
            data-testid="macro-assign-{i}"
            aria-pressed={armed === i}
            aria-label={t(m.macro_assign_label, { name: label(i) })}
            title={t(m.macro_assign)}
            onclick={() => onarm(armed === i ? null : i)}>🎯</button
          >
        </span>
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
