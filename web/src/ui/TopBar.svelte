<script lang="ts">
  import type { EngineSnapshot } from '../engine/engineHost.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import LanguageSelect from './LanguageSelect.svelte';

  let {
    store,
    state,
    snapshot,
    keysTo,
  }: { store: PatchStore; state: PatchStore['state']; snapshot: EngineSnapshot; keysTo: 'notes' | 'typing' } = $props();
</script>

<header class="topbar">
  <h1>LLM Synth</h1>
  <span class="patch" data-testid="patch-name" title={t(m.topbar_patch_name)}>{state.patch.name}</span>
  {#if state.edited}
    <span class="edited" data-testid="edited-marker">● {t(m.topbar_edited)}</span>
  {/if}
  {#if snapshot.pattern.running}
    <span class="live" data-testid="pattern-indicator">{t(m.topbar_pattern_running)}</span>
  {/if}
  <span class="spacer"></span>
  <span class="keys" data-testid="keys-indicator" data-keys={keysTo} title={t(m.keys_indicator_label)}>{keysTo === 'notes' ? t(m.keys_to_notes) : t(m.keys_to_typing)}</span>
  <button type="button" data-testid="undo" disabled={!state.canUndo} onclick={() => store.undo()}>{t(m.topbar_undo)}</button>
  <button type="button" data-testid="redo" disabled={!state.canRedo} onclick={() => store.redo()}>{t(m.topbar_redo)}</button>
  <LanguageSelect />
</header>

<style>
  .topbar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    align-items: center;
    padding: 0.5rem 1rem;
    border-bottom: 1px solid #2b2f3b;
  }
  h1 {
    margin: 0;
    font-size: 1.1rem;
    font-weight: 600;
  }
  .patch {
    font-weight: 500;
    min-width: 0;
    overflow-wrap: anywhere;
  }
  .edited {
    color: #e6b54f;
    font-size: 0.85rem;
  }
  .live {
    color: #7fd1ae;
    font-size: 0.85rem;
  }
  .keys {
    font-size: 0.85rem;
    color: #7fd1ae;
  }
  .keys[data-keys='typing'] {
    color: #e6b54f;
  }
  .spacer {
    flex: 1;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
  button:disabled {
    opacity: 0.4;
  }
</style>
