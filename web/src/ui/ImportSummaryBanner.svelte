<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { reasonText } from './reasons.ts';
  import type { ImportSummary } from '../library/library.ts';

  let { summary, ondismiss }: { summary: ImportSummary; ondismiss: () => void } = $props();
</script>

<div class="banner" role="status" data-testid="import-summary">
  <span data-testid="import-summary-text">{t(m.import_summary, { imported: summary.imported, present: summary.alreadyPresent, rejected: summary.rejected.length })}</span>
  <button type="button" onclick={ondismiss}>{t(m.settings_close)}</button>
  {#if summary.rejected.length > 0}
    <ul data-testid="import-rejections">
      {#each summary.rejected as r}
        <li>{t(m.import_rejected_item, { name: r.name, reason: reasonText(r.reason) })}</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .banner {
    margin: 0.25rem 0;
    padding: 0.5rem 0.75rem;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    background: #1d2029;
  }
  ul {
    margin: 0.4rem 0 0;
    padding-left: 1.2rem;
    color: #ff8d8d;
    font-size: 0.85rem;
  }
  button {
    float: right;
    background: #14161c;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
</style>
