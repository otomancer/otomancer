<script lang="ts">
  import { onMount } from 'svelte';
  import * as m from '../paraglide/messages.js';
  import { t, fmt } from '../i18n/i18n.svelte.ts';
  import type { StorageStatus } from '../library/library.ts';

  let { status, onclose }: { status: () => Promise<StorageStatus>; onclose: () => void } = $props();
  let info = $state<StorageStatus | null>(null);
  onMount(() => void status().then((s) => (info = s)));
  const megabytes = (bytes: number) => `${fmt.number(bytes / 1_000_000, { maximumFractionDigits: 1 })} MB`;
</script>

<div class="panel" role="dialog" aria-label={t(m.settings_title)} data-testid="settings-panel">
  <h2>{t(m.settings_title)}</h2>
  <h3>{t(m.settings_storage)}</h3>
  <dl>
    <dt>{t(m.settings_persistence)}</dt>
    <dd data-testid="settings-persistence">
      {info === null || info.persisted === null ? t(m.settings_persisted_unknown) : info.persisted ? t(m.settings_persisted_yes) : t(m.settings_persisted_no)}
    </dd>
    <dt>{t(m.settings_usage)}</dt>
    <dd data-testid="settings-usage">
      {info === null || info.usage === null || info.quota === null ? t(m.settings_usage_unknown) : t(m.settings_usage_value, { used: megabytes(info.usage), quota: megabytes(info.quota) })}
    </dd>
  </dl>
  <button type="button" onclick={onclose}>{t(m.settings_close)}</button>
</div>

<style>
  .panel {
    margin: 0.5rem 1rem;
    padding: 0.75rem 1rem;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    background: #1d2029;
  }
  h2,
  h3 {
    margin: 0 0 0.4rem;
    font-size: 1rem;
  }
  h3 {
    font-size: 0.9rem;
    color: #9aa1b2;
  }
  dt {
    font-weight: 600;
  }
  dd {
    margin: 0 0 0.5rem;
  }
  button {
    background: #14161c;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.7rem;
  }
</style>
