<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import type { Provenance } from '../library/entry.ts';

  let { name, provenance, onsave, ondismiss }: { name: string; provenance: Provenance | undefined; onsave: () => void; ondismiss: () => void } = $props();
</script>

<!-- A shared Patch is loaded but nothing is stored until Save to Library (docs/library.md, Opening a share link). -->
<div class="banner" role="status" data-testid="shared-banner">
  <span class="head">{t(m.shared_banner, { name })}</span>
  {#if provenance?.prompt}<span class="detail" data-testid="shared-prompt">{t(m.shared_prompt, { text: provenance.prompt })}</span>{/if}
  {#if provenance?.explanation}<span class="detail">{t(m.shared_explanation, { text: provenance.explanation })}</span>{/if}
  <span class="actions">
    <button type="button" data-testid="shared-save" onclick={onsave}>{t(m.shared_save)}</button>
    <button type="button" data-testid="shared-dismiss" onclick={ondismiss}>{t(m.shared_dismiss)}</button>
  </span>
</div>

<style>
  .banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    margin: 0.25rem 0;
    padding: 0.5rem 0.75rem;
    border: 1px solid #7fd1ae;
    border-radius: 4px;
    background: #1a2a25;
  }
  .detail {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .actions {
    margin-left: auto;
    display: flex;
    gap: 0.5rem;
  }
  button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
</style>
