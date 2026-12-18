<script lang="ts">
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  let { host, snapshot }: { host: EngineHost; snapshot: EngineSnapshot } = $props();
</script>

{#if snapshot.status === 'failed'}
  <!-- Engine stopped (docs/ui.md, Engine and provider states). No automatic restart: the user decides. -->
  <div class="banner" role="alert" data-testid="engine-banner">
    <span>{t(m.engine_stopped_banner)}</span>
    {#if snapshot.error}<span class="detail" data-testid="engine-banner-detail">{snapshot.error}</span>{/if}
    <!-- The click is the user gesture the new AudioContext needs. -->
    <button type="button" data-testid="engine-restart" onclick={() => void host.restart()}>{t(m.engine_restart)}</button>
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
    border: 1px solid #ff8d8d;
    border-radius: 4px;
    background: #2a1a1d;
  }
  .detail {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  button {
    margin-left: auto;
  }
</style>
