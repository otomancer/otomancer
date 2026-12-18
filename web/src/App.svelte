<script lang="ts">
  import { onMount } from 'svelte';
  import { definition } from '@llm-synth/schema';
  import { loadInit } from './factory/factory.ts';
  import { patchToBlob } from './validation/validate.ts';
  import type { EngineHost, EngineSnapshot } from './engine/engineHost.ts';
  import * as m from './paraglide/messages.js';
  import { t } from './i18n/i18n.svelte.ts';
  import Keyboard from './ui/Keyboard.svelte';
  import LanguageSelect from './ui/LanguageSelect.svelte';

  // The UI reaches the engine only through EngineHost.
  let { host }: { host: EngineHost } = $props();

  let snapshot = $state<EngineSnapshot>({ status: 'idle', activeVoices: 0, peak: 0 });
  let patchSent = false;

  onMount(() => {
    snapshot = host.snapshot;
    const unsubscribe = host.subscribe((s) => {
      snapshot = s;
      if (s.status === 'ready' && !patchSent) {
        patchSent = true;
        // Init is the factory asset, loaded through validation: the only path a Patch takes to the engine.
        host.loadPatch(0, patchToBlob(definition, loadInit().patch));
      }
    });
    void host.start();

    // Browsers only let audio run after a user gesture.
    const resume = () => void host.resume();
    window.addEventListener('pointerdown', resume, { capture: true });
    window.addEventListener('keydown', resume, { capture: true });
    return () => {
      unsubscribe();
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

<main>
  <h1>LLM Synth</h1>
  <p
    class="status"
    data-testid="engine-status"
    data-status={snapshot.status}
    data-voices={snapshot.activeVoices}
    data-peak={snapshot.peak}
  >
    {statusText}
  </p>
  <Keyboard {host} />
  <p class="hint" data-testid="keyboard-hint">{t(m.keyboard_hint)}</p>
  <LanguageSelect />
</main>

<style>
  :global(body) {
    margin: 0;
    background: #14161c;
    color: #e6e8ee;
    font-family: system-ui, sans-serif;
  }
  main {
    max-width: 64rem;
    margin: 0 auto;
    padding: 2rem 1rem;
  }
  h1 {
    margin: 0 0 0.5rem;
    font-weight: 600;
  }
  .status {
    margin: 0 0 1.5rem;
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
