<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  // The Prompt composer (docs/ui.md, Generate mode). Enter sends and Esc leaves the box (the keyboard controller blurs
  // a text field on Esc). While an IME is composing, Enter commits the text and must not send.
  let {
    running,
    off,
    ongenerate,
    oncancel,
    onaddkey,
    provider,
  }: {
    running: boolean;
    /** Why Generation is unavailable, or null. */
    off: 'nokey' | 'morph' | 'unsupported' | null;
    ongenerate: (prompt: string, count: number) => void;
    oncancel: () => void;
    onaddkey: () => void;
    /** The active provider's name, for the "not available yet" note. */
    provider: string;
  } = $props();

  let text = $state('');
  let count = $state(1);
  const canSend = $derived(off === null && !running && text.trim() !== '');

  function send() {
    if (!canSend) return;
    ongenerate(text, count);
    text = '';
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    send();
  }
</script>

<form class="composer" onsubmit={(e) => (e.preventDefault(), send())}>
  <label for="prompt-composer">{t(m.composer_label)}</label>
  <textarea
    id="prompt-composer"
    data-prompt-composer
    data-testid="prompt-composer"
    rows="3"
    placeholder={t(m.composer_placeholder)}
    bind:value={text}
    {onkeydown}
  ></textarea>
  {#if off === 'nokey'}
    <p class="note" data-testid="composer-nokey">
      {t(m.composer_nokey)}
      <button type="button" onclick={onaddkey}>{t(m.nokey_add)}</button>
    </p>
  {:else if off === 'unsupported'}
    <p class="note" data-testid="composer-unsupported">
      {t(m.composer_unsupported, { provider })}
      <button type="button" onclick={onaddkey}>{t(m.settings_title)}</button>
    </p>
  {:else if off === 'morph'}
    <p class="note" data-testid="composer-morph">{t(m.composer_morph)}</p>
  {/if}
  <div class="actions">
    <label class="count">{t(m.composer_variations)}
      <select data-testid="variations-count" bind:value={count} disabled={running}>
        {#each [1, 2, 3, 4] as n (n)}<option value={n}>{n}</option>{/each}
      </select>
    </label>
    {#if running}
      <button type="button" data-testid="cancel-generation" onclick={oncancel}>{t(m.composer_cancel)}</button>
    {/if}
    <button type="submit" data-testid="generate" disabled={!canSend}>{t(m.composer_generate)}</button>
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
