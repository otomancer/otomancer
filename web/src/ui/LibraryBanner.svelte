<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  let { writeFailed, evicted, onexport, ondismissevicted }: { writeFailed: boolean; evicted: boolean; onexport: () => void; ondismissevicted: () => void } = $props();
</script>

{#if writeFailed}
  <!-- A storage error never discards the sound: it stays in memory and keeps playing (docs/library.md, Failure handling). -->
  <div class="banner" role="alert" data-testid="library-write-failed">
    <span>{t(m.library_write_failed)}</span>
    <button type="button" data-testid="library-export-now" onclick={onexport}>{t(m.library_export_now)}</button>
  </div>
{/if}
{#if evicted}
  <div class="banner" role="alert" data-testid="library-evicted">
    <span>{t(m.library_evicted)}</span>
    <button type="button" onclick={ondismissevicted}>{t(m.settings_close)}</button>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    margin: 0.25rem 0;
    padding: 0.5rem 0.75rem;
    border: 1px solid #e6b54f;
    border-radius: 4px;
    background: #2a251a;
  }
  button {
    margin-left: auto;
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
</style>
