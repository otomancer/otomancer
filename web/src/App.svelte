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
  import { createHoldState } from './state/holdState.ts';
  import { createKeyboardController } from './state/keyboardController.ts';
  import type { TargetLike } from './state/keyboardController.ts';
  import { createKeyboardInput } from './state/keyboardInput.ts';
  import { loadLayoutMap } from './state/keyLabels.ts';
  import type { LayoutMapLike } from './state/keyLabels.ts';
  import { isTextField } from './state/undoShortcuts.ts';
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

  // The computer keyboard (docs/input.md): shared octave and velocity, the hold layer and the key behaviour.
  const saved = settingsStorage !== null ? loadSettings(settingsStorage) : null;
  const input = createKeyboardInput({
    initial: { octave: saved?.octave, velocity: saved?.velocity, keyLabels: saved?.keyLabels },
    onChange: (changes) => settingsStorage !== null && updateSettings(settingsStorage, changes),
  });
  let inputState = $state(input.state);
  let layout = $state<LayoutMapLike | null>(null);
  let keysTo = $state<'notes' | 'typing'>('notes');
  let refusedByKeys = $state(false);
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const hold = createHoldState({
    noteOn: (note, velocity) => host.noteOn(note, velocity),
    noteOff: (note) => host.noteOff(note),
    allNotesOff: () => host.allNotesOff(),
  });
  const controller = createKeyboardController({
    hold,
    input,
    store,
    togglePlay: () => {
      if (patchState.patch.pattern.mode === 'off') return;
      void host.resume();
      host.transport(!snapshot.pattern.playing);
    },
    stopPattern: () => host.transport(false),
    // The composer arrives with Generation; until then Enter has nowhere to go.
    focusPrompt: () => document.querySelector<HTMLElement>('[data-prompt-composer]')?.focus(),
    canPlay: () => snapshot.status === 'ready',
    onRefused: () => {
      void host.resume();
      refusedByKeys = true;
    },
  });
  $effect(() => {
    if (snapshot.status === 'ready') refusedByKeys = false;
  });

  /** An element as the controller sees it; `tabFocused` is a control reached with Tab. */
  function targetOf(el: EventTarget | null): TargetLike | null {
    if (!(el instanceof HTMLElement)) return null;
    let tabFocused = false;
    try {
      tabFocused = el.matches(':focus-visible');
    } catch {
      // an engine without :focus-visible: treat as mouse-focused
    }
    return { tagName: el.tagName, type: (el as HTMLInputElement).type, isContentEditable: el.isContentEditable, tabFocused, blur: () => el.blur() };
  }

  /** After a mouse click or a touch, a control gives up focus so keys go straight back to notes (docs/input.md). */
  function releaseClickedFocus(selector: string) {
    setTimeout(() => {
      const el = document.activeElement;
      if (el instanceof HTMLElement && el !== document.body && el.matches(selector) && !isTextField(targetOf(el)) && !el.matches(':focus-visible')) el.blur();
    }, 0);
  }

  onMount(() => {
    snapshot = host.snapshot;
    const unsubscribeStore = store.subscribe((s) => (patchState = s));
    const unsubscribe = host.subscribe((s) => (snapshot = s));
    // Every new engine (first start or restart) is loaded from the app's current Patch, edits made meanwhile included.
    const unbindEngine = bindEngineToStore(host, store);
    const unsubscribeInput = input.subscribe((s) => (inputState = s));
    void loadLayoutMap(navigator as Navigator & { keyboard?: { getLayoutMap(): Promise<LayoutMapLike> } }).then((map) => (layout = map));
    const onKey = (e: KeyboardEvent) =>
      controller.keyDown({
        code: e.code,
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        repeat: e.repeat,
        isComposing: e.isComposing || e.keyCode === 229, // 229: an IME key some browsers do not flag
        target: targetOf(e.target),
        preventDefault: () => e.preventDefault(),
      });
    const onKeyUp = (e: KeyboardEvent) => controller.keyUp({ code: e.code });
    const onFocusIn = (e: FocusEvent) => {
      const target = targetOf(e.target);
      keysTo = controller.keysGoTo(target);
      controller.focusMoved(target);
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = targetOf(e.relatedTarget);
      keysTo = controller.keysGoTo(target);
      controller.focusMoved(target);
    };
    const onHidden = () => document.visibilityState === 'hidden' && controller.focusLost();
    const onBlur = () => controller.focusLost();
    // Clicks and touches give up focus; a select does so once a value was chosen (its popup must stay open).
    const onPointerUp = () => releaseClickedFocus('button, input:not([type=text]):not([type=number]):not([type=search])');
    const onChange = (e: Event) => e.target instanceof HTMLSelectElement && releaseClickedFocus('select');
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pointerup', onPointerUp, { capture: true });
    window.addEventListener('change', onChange, { capture: true });
    void host.start();

    // Browsers only let audio run after a user gesture.
    const resume = () => void host.resume();
    window.addEventListener('pointerdown', resume, { capture: true });
    window.addEventListener('keydown', resume, { capture: true });
    return () => {
      unsubscribe();
      unbindEngine();
      unsubscribeStore();
      unsubscribeInput();
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pointerup', onPointerUp, { capture: true });
      window.removeEventListener('change', onChange, { capture: true });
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

<TopBar {store} state={patchState} {snapshot} {keysTo} />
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
  <GenerateMode {host} {store} state={patchState} {snapshot} {hold} {input} {inputState} {layout} {refusedByKeys} onpanic={() => controller.panic()} />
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
