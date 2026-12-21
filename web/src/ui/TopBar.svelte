<script lang="ts">
  import type { EngineSnapshot } from '../engine/engineHost.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import type { ViewMode } from './viewMode.ts';
  import type { KeysTo } from '../state/keyboardController.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';

  let {
    store,
    state: patchState,
    snapshot,
    keysTo,
    midi = null,
    onmidi = () => {},
    favourite = null,
    onfavourite = () => {},
    onsave = () => {},
    onshare = () => {},
    onsettings = () => {},
    morph = null,
    mode,
    onmode,
    onstep = () => {},
    onlibrary = () => {},
    plugin = false,
  }: {
    mode: ViewMode;
    onmode: (mode: ViewMode) => void;
    /** Perform mode: ◀ ▶ and the Library drawer. */
    onstep?: (direction: -1 | 1) => void;
    onlibrary?: () => void;
    /** In the Plugin: no mode switch (Perform only for now), no Settings (providers and keys have no use yet), no Share (its link would carry the webview's address). */
    plugin?: boolean;
    store: PatchStore;
    state: PatchStore['state'];
    snapshot: EngineSnapshot;
    keysTo: KeysTo;
    /** The MIDI indicator; null where WebMIDI is unavailable. `activity` changes with every incoming message. */
    midi?: { readonly devices: readonly string[]; readonly activity: number } | null;
    onmidi?: () => void;
    /** Whether the current Library entry is a favourite; null while the Patch has no entry. */
    favourite?: boolean | null;
    onfavourite?: () => void;
    onsave?: () => void;
    onshare?: () => void;
    onsettings?: () => void;
    /** The Morph position while Morph is engaged; null otherwise. */
    morph?: { readonly position: number } | null;
  } = $props();

  // The LED lights for a moment on every message.
  let led = $state(false);
  let lastActivity = 0;
  let ledTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const activity = midi?.activity ?? 0;
    if (activity === lastActivity) return;
    lastActivity = activity;
    led = true;
    clearTimeout(ledTimer);
    ledTimer = setTimeout(() => (led = false), 80);
  });
  $effect(() => () => clearTimeout(ledTimer));
  const midiLabel = $derived(
    midi === null || midi.devices.length === 0 ? t(m.midi_indicator_none) : midi.devices.length === 1 ? midi.devices[0]! : t(m.midi_indicator_count, { count: midi.devices.length }),
  );
</script>

<header class="topbar">
  <h1>Otomancer</h1>
  {#if !plugin}
  <span class="views" role="group" aria-label={t(m.view_label)} title={t(m.view_title)}>
    <button type="button" data-testid="view-generate" aria-pressed={mode === 'generate'} onclick={() => onmode('generate')}>{t(m.view_generate)}</button>
    <button type="button" data-testid="view-perform" aria-pressed={mode === 'perform'} onclick={() => onmode('perform')}>{t(m.view_perform)}</button>
  </span>
  {/if}
  {#if mode === 'perform'}
    <button type="button" data-testid="previous-patch" aria-label={t(m.topbar_previous)} title={t(m.topbar_previous)} onclick={() => onstep(-1)}>◀</button>
  {/if}
  <span class="patch" data-testid="patch-name" title={t(m.topbar_patch_name)}>{patchState.patch.name}</span>
  {#if mode === 'perform'}
    <button type="button" data-testid="next-patch" aria-label={t(m.topbar_next)} title={t(m.topbar_next)} onclick={() => onstep(1)}>▶</button>
    <button type="button" data-testid="open-library" onclick={onlibrary}>{t(m.topbar_library)}</button>
  {/if}
  {#if patchState.edited}
    <span class="edited" data-testid="edited-marker">● {t(m.topbar_edited)}</span>
  {/if}
  {#if snapshot.pattern.running}
    <span class="live" data-testid="pattern-indicator">{t(m.topbar_pattern_running)}</span>
  {/if}
  {#if morph}
    <span class="live" data-testid="morph-indicator">{t(m.morph_indicator, { percent: Math.round(morph.position * 100) })}</span>
  {/if}
  <span class="spacer"></span>
  {#if !plugin}
  <span class="keys" data-testid="keys-indicator" data-keys={keysTo} title={t(m.keys_indicator_label)}>{keysTo === 'notes' ? t(m.keys_to_notes) : t(m.keys_to_typing)}</span>
  {/if}
  {#if midi}
    <button type="button" class="midi" data-testid="midi-indicator" title={t(m.midi_indicator_title)} onclick={onmidi}>
      <span class="led" class:on={led} data-testid="midi-led" aria-hidden="true"></span>{midiLabel}
    </button>
  {/if}
  <button type="button" data-testid="undo" disabled={!patchState.canUndo} onclick={() => store.undo()}>{t(m.topbar_undo)}</button>
  <button type="button" data-testid="redo" disabled={!patchState.canRedo} onclick={() => store.redo()}>{t(m.topbar_redo)}</button>
  <button type="button" data-testid="favourite" aria-pressed={favourite === true} disabled={favourite === null} title={favourite ? t(m.rail_unfavourite) : t(m.rail_favourite)} onclick={onfavourite}>{favourite ? '★' : '☆'}</button>
  <button type="button" data-testid="save" title={t(m.topbar_save_title)} onclick={onsave}>{t(m.topbar_save)}</button>
  {#if !plugin}
  <button type="button" data-testid="share" title={t(m.topbar_share_title)} onclick={onshare}>{t(m.topbar_share)}</button>
  {/if}
  {#if !plugin}
  <button type="button" data-testid="settings" onclick={onsettings}>{t(m.topbar_settings)}</button>
  {/if}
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
  .midi {
    display: inline-flex;
    gap: 0.4rem;
    align-items: center;
    font-size: 0.85rem;
  }
  .led {
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    background: #2b2f3b;
  }
  .led.on {
    background: #7fd1ae;
  }
  .views {
    display: inline-flex;
  }
  .views button[aria-pressed='true'] {
    border-color: #7fd1ae;
    color: #7fd1ae;
  }
  button:disabled {
    opacity: 0.4;
  }
</style>
