<script lang="ts">
  import type { Draft } from './draft.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  // The Prompt composer (docs/ui.md, Generate mode). A toggle chooses New sound or Refine "<current Patch>"; while Morph is
  // engaged the same two are "Generate B" and "Refine B", and the result goes to B. Enter sends and Esc leaves the box (the
  // keyboard controller blurs a text field on Esc). While an IME is composing, Enter commits the text and must not send.
  let {
    running,
    off,
    ongenerate,
    onrefine,
    oncancel,
    onaddkey,
    refineName,
    morph,
    draft = $bindable(),
  }: {
    /** What is typed and chosen; the app's, so both modes share it and a mode switch keeps it. */
    draft: Draft;
    running: boolean;
    /** Why Generation is unavailable, or null. */
    off: 'nokey' | 'nomodel' | null;
    ongenerate: (prompt: string, count: number) => void;
    onrefine: (instruction: string, count: number) => void;
    /** The label name of the Patch Refine would start from (B while Morph is engaged); null when there is none yet. */
    refineName: string | null;
    /** Morph is engaged: the composer targets B. */
    morph: boolean;
    oncancel: () => void;
    onaddkey: () => void;
  } = $props();

  const refining = $derived(draft.mode === 'refine');
  const canSend = $derived(off === null && !running && draft.text.trim() !== '' && (!refining || refineName !== null));

  function send() {
    if (!canSend) return;
    if (refining) onrefine(draft.text, draft.count);
    else ongenerate(draft.text, draft.count);
    draft.text = '';
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  }
</script>

<form class="composer" onsubmit={(e) => (e.preventDefault(), send())}>
  <div class="mode" role="radiogroup" aria-label={t(m.composer_mode)}>
    <button type="button" role="radio" data-testid="mode-new" aria-checked={!refining} onclick={() => (draft.mode = 'new')}>{morph ? t(m.composer_generate_b) : t(m.composer_mode_new)}</button>
    <button type="button" role="radio" data-testid="mode-refine" aria-checked={refining} onclick={() => (draft.mode = 'refine')}>
      {morph ? t(m.composer_mode_refine_b, { name: refineName ?? '…' }) : t(m.composer_mode_refine, { name: refineName ?? '…' })}
    </button>
  </div>
  <label for="prompt-composer">{refining ? t(m.composer_label_refine) : t(m.composer_label)}</label>
  <textarea
    id="prompt-composer"
    data-prompt-composer
    data-testid="prompt-composer"
    rows="3"
    placeholder={refining ? t(m.composer_placeholder_refine) : t(m.composer_placeholder)}
    bind:value={draft.text}
    {onkeydown}
  ></textarea>
  {#if off !== null}
    <p class="note" data-testid="composer-nokey">
      {off === 'nokey' ? t(m.composer_nokey) : t(m.composer_nomodel)}
      <button type="button" onclick={onaddkey}>{off === 'nokey' ? t(m.nokey_add) : t(m.nomodel_choose)}</button>
    </p>
  {:else if morph}
    <p class="note" data-testid="composer-morph">{refining && refineName === null ? t(m.composer_morph_no_b) : t(m.composer_morph)}</p>
  {/if}
  <div class="actions">
    <label class="count">{t(m.composer_variations)}
      <select data-testid="variations-count" bind:value={draft.count} disabled={running}>
        {#each [1, 2, 3, 4] as n (n)}<option value={n}>{n}</option>{/each}
      </select>
    </label>
    {#if running}
      <button type="button" data-testid="cancel-generation" onclick={oncancel}>{t(m.composer_cancel)}</button>
    {/if}
    <button type="submit" data-testid="generate" disabled={!canSend}>{refining ? t(m.composer_refine) : morph ? t(m.composer_generate_b) : t(m.composer_generate)}</button>
  </div>
</form>

<style>
  .composer {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    margin-top: 0.75rem;
  }
  label {
    font-size: 0.85rem;
    color: #9aa1b2;
  }
  textarea {
    resize: vertical;
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.4rem 0.5rem;
    font: inherit;
  }
  .mode {
    display: flex;
    gap: 0.4rem;
    flex-wrap: wrap;
  }
  .mode button[aria-checked='true'] {
    border-color: #7fd1ae;
  }
  .note {
    margin: 0;
    font-size: 0.85rem;
    color: #e6b54f;
  }
  .count {
    margin-right: auto;
    display: flex;
    gap: 0.4rem;
    align-items: center;
  }
  select {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.3rem;
  }
  .actions {
    display: flex;
    gap: 0.5rem;
    justify-content: flex-end;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
  button[type='submit']:not(:disabled) {
    border-color: #7fd1ae;
  }
</style>
