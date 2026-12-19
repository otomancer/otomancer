<script lang="ts">
  import { onMount } from 'svelte';
  import { definition } from '@llm-synth/schema';
  import { loadInit } from './factory/factory.ts';
  import type { EngineHost, EngineSnapshot } from './engine/engineHost.ts';
  import { noPattern } from './engine/protocol.ts';
  import * as m from './paraglide/messages.js';
  import { t } from './i18n/i18n.svelte.ts';
  import { browserEnvironment } from './i18n/browser.ts';
  import { loadSettings, updateSettings } from './settings/settings.ts';
  import { bindEngineToStore } from './state/engineSync.ts';
  import { createPatchStore } from './state/patchStore.ts';
  import { isTextField, undoRedoShortcut } from './state/undoShortcuts.ts';
  import EngineBanner from './ui/EngineBanner.svelte';
  import GenerateMode from './ui/GenerateMode.svelte';
  import TopBar from './ui/TopBar.svelte';

  // The UI reaches the engine only through EngineHost.
  let { host }: { host: EngineHost } = $props();

  let snapshot = $state<EngineSnapshot>({ status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern });

  const settingsStorage = browserEnvironment().storage;

  // The app owns the current Patch; Init (a factory Patch, through validation) is where it starts.
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const store = createPatchStore({
    host,
    definition,
    initial: loadInit().patch,
    tempoLock: settingsStorage !== null && loadSettings(settingsStorage).tempoLock === true,
    onTempoLockChange: (tempoLock) => settingsStorage !== null && updateSettings(settingsStorage, { tempoLock }),
  });
  let patchState = $state(store.state);

  onMount(() => {
    snapshot = host.snapshot;
    const unsubscribeStore = store.subscribe((s) => (patchState = s));
    const unsubscribe = host.subscribe((s) => (snapshot = s));
    // Every new engine (first start or restart) is loaded from the app's current Patch, edits made meanwhile included.
    const unbindEngine = bindEngineToStore(host, store);
    const onKey = (e: KeyboardEvent) => {
      const action = undoRedoShortcut(e);
      if (!action || isTextField(e.target as HTMLElement | null)) return;
      e.preventDefault();
      if (action === 'undo') store.undo();
      else store.redo();
    };
    window.addEventListener('keydown', onKey);
    void host.start();

    // Browsers only let audio run after a user gesture.
    const resume = () => void host.resume();
    window.addEventListener('pointerdown', resume, { capture: true });
    window.addEventListener('keydown', resume, { capture: true });
    return () => {
      unsubscribe();
      unbindEngine();
      unsubscribeStore();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', resume, { capture: true });
      window.removeEventListener('keydown', resume, { capture: true });
    };
  });

  const statusText = $derived(
    snapshot.status === 'ready'
      ? t(m.engine_ready)
      : snapshot.status === 'failed'
        ? t(m.engine_failed, { error: snapshot.error ?? t(m.engine_unknown_error) })
        : t(m.engine_loading),
  );
</script>

<TopBar {store} state={patchState} {snapshot} />
<main>
  <EngineBanner {host} {snapshot} />
  <p
    class="status"
    data-testid="engine-status"
    data-status={snapshot.status}
    data-voices={snapshot.activeVoices}
    data-peak={snapshot.peak}
  >
    {statusText}
  </p>
  <p class="hint" data-testid="keyboard-hint">{t(m.keyboard_hint)}</p>
  <GenerateMode {host} {store} state={patchState} {snapshot} />
</main>

<style>
  :global(body) {
    margin: 0;
    background: #14161c;
    color: #e6e8ee;
    font-family: system-ui, sans-serif;
  }
  main {
    max-width: 96rem;
    margin: 0 auto;
    padding: 0.5rem 1rem;
  }
  .status {
    margin: 0 0 0.25rem;
    color: #9aa1b2;
  }
  .status[data-status='ready'] {
    color: #7fd1ae;
  }
  .status[data-status='failed'] {
    color: #ff8d8d;
  }
  .hint {
    color: #9aa1b2;
    font-size: 0.9rem;
  }
</style>
