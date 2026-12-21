<script lang="ts" module>
  export type Section = 'providers' | 'midi' | 'language' | 'privacy' | 'storage';
</script>

<script lang="ts">
  import { onMount } from 'svelte';
  import type { ComponentProps } from 'svelte';
  import * as m from '../paraglide/messages.js';
  import { t, fmt } from '../i18n/i18n.svelte.ts';
  import type { StorageStatus } from '../library/library.ts';
  import LanguageSelect from './LanguageSelect.svelte';
  import MidiSettings from './MidiSettings.svelte';
  import PrivacySection from './PrivacySection.svelte';
  import ProvidersSection from './ProvidersSection.svelte';

  // The Settings screen (docs/ui.md, docs/privacy.md): Providers, MIDI, Language, Privacy and storage info.
  const ALL_SECTIONS: readonly Section[] = ['providers', 'midi', 'language', 'privacy', 'storage'];
  const tabLabel = (s: Section) =>
    ({ providers: t(m.settings_tab_providers), midi: t(m.settings_tab_midi), language: t(m.settings_tab_language), privacy: t(m.settings_tab_privacy), storage: t(m.settings_tab_storage) })[s];

  let {
    section = $bindable('providers'),
    sections = ALL_SECTIONS,
    status,
    providers,
    midi,
    plugin = false,
    keysWhere = null,
    onclose,
  }: {
    section?: Section;
    /** The sections to offer: the Plugin has no Storage (the browser's storage status) (docs/privacy.md, Plugin). */
    sections?: readonly Section[];
    status: () => Promise<StorageStatus>;
    providers: Omit<ComponentProps<typeof ProvidersSection>, 'ondetails'> | null;
    /** The Plugin's window: its Privacy text, and where its keys are kept. */
    plugin?: boolean;
    keysWhere?: 'keychain' | 'file' | null;
    /** Absent when the browser has no WebMIDI. */
    midi: ComponentProps<typeof MidiSettings> | null;
    onclose: () => void;
  } = $props();

  let info = $state<StorageStatus | null>(null);
  onMount(() => void status().then((s) => (info = s)));
  const megabytes = (bytes: number) => `${fmt.number(bytes / 1_000_000, { maximumFractionDigits: 1 })} MB`;
</script>

<div class="panel" role="dialog" aria-label={t(m.settings_title)} data-testid="settings-panel">
  <div class="head">
    <h2>{t(m.settings_title)}</h2>
    <button type="button" data-testid="settings-close" onclick={onclose}>{t(m.settings_close)}</button>
  </div>
  <div class="tabs" role="tablist" aria-label={t(m.settings_section_nav)}>
    {#each sections as s (s)}
      <button type="button" role="tab" aria-selected={section === s} data-testid="settings-tab-{s}" onclick={() => (section = s)}>{tabLabel(s)}</button>
    {/each}
  </div>

  {#if section === 'providers' && providers}
    <ProvidersSection {...providers} ondetails={() => (section = 'privacy')} />
  {:else if section === 'midi'}
    {#if midi}<MidiSettings {...midi} />{:else}<p data-testid="midi-unavailable">{t(m.midi_unavailable)}</p>{/if}
  {:else if section === 'language'}
    <LanguageSelect />
  {:else if section === 'privacy'}
    <PrivacySection {plugin} {keysWhere} />
  {:else}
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
  {/if}
</div>

<style>
  .panel {
    margin: 0.5rem 1rem;
    padding: 0.75rem 1rem;
    border: 1px solid #2b2f3b;
    border-radius: 6px;
    background: #1d2029;
  }
  .head {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    margin: 0.4rem 0 0.75rem;
  }
  .tabs button[aria-selected='true'] {
    border-color: #8fb4ff;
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
