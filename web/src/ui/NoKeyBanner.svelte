<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  // "No API key" (docs/ui.md, Engine and provider states): the app works without a key; this only says Generation is off.
  // A saved endpoint can also be off for want of a model.
  let { provider, reason, onadd }: { provider: string; reason: 'nokey' | 'nomodel'; onadd: () => void } = $props();
</script>

<div class="banner" role="status" data-testid="no-key-banner">
  <span>{reason === 'nokey' ? t(m.nokey_banner, { provider }) : t(m.nomodel_banner, { provider })}</span>
  <button type="button" data-testid="add-key" onclick={onadd}>{reason === 'nokey' ? t(m.nokey_add) : t(m.nomodel_choose)}</button>
</div>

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
  }
</style>
