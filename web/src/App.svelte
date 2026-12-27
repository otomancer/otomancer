<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { definition } from '@otomancer/schema';
  import { loadInit } from './factory/factory.ts';
  import { createLibrary } from './library/library.ts';
  import type { LibraryEnvironment } from './library/library.ts';
  import { indexedDbStorage } from './library/idb-storage.ts';
  import type { ChannelLike } from './library/idb-storage.ts';
  import { stepTarget, visibleItems } from './library/browse.ts';
  import type { Filter } from './library/browse.ts';
  import type { EngineHost, EngineSnapshot } from './engine/engineHost.ts';
  import { noPattern } from './engine/protocol.ts';
  import * as m from './paraglide/messages.js';
  import { i18n, t } from './i18n/i18n.svelte.ts';
  import { localizedFactory } from './factory/localize.ts';
  import { browserEnvironment } from './i18n/browser.ts';
  import { SETTINGS_KEY, loadSettings, updateSettings } from './settings/settings.ts';
  import { bindEngineToStore } from './state/engineSync.ts';
  import { bindOutsideChanges } from './state/outsideChanges.ts';
  import { createPatchStore } from './state/patchStore.ts';
  import { createHoldState } from './state/holdState.ts';
  import { createKeyboardController } from './state/keyboardController.ts';
  import type { KeysTo, TargetLike } from './state/keyboardController.ts';
  import { createKeyboardInput } from './state/keyboardInput.ts';
  import { loadLayoutMap } from './state/keyLabels.ts';
  import type { LayoutMapLike } from './state/keyLabels.ts';
  import { isTextField } from './state/undoShortcuts.ts';
  import { createMidiConnection } from './state/midiAccess.ts';
  import { browserMidiEnvironment } from './state/midiBrowser.ts';
  import { createMidiInput } from './state/midiInput.ts';
  import type { MidiNotice } from './state/midiInput.ts';
  import { MORPH_TARGET, defaultBindings } from './state/midiBindings.ts';
  import { createMorph, sourceOfPatch } from './state/morph.ts';
  import type { MorphSource, MorphState } from './state/morph.ts';
  import { createToasts } from './state/toasts.ts';
  import { createLevelling } from './loudness/meter.ts';
  import { createGenerator, parseRunningNote, runningNote } from './state/generation.ts';
  import type { GeneratorState } from './state/generation.ts';
  import { createAdapter } from './llm/adapters.ts';
  import { languageName } from './llm/compose.ts';
  import type { PreparedImage } from './image/prepare.ts';
  import type { StreamFetch } from './llm/adapter.ts';
  import { createKeyStore } from './keys/keyStore.ts';
  import type { KeyStorage } from './keys/keyStore.ts';
  import { DEFAULT_MODEL, DEFAULT_PROVIDER, isProvider } from './providers/models.ts';
  import type { Provider } from './providers/models.ts';
  import { createCompatibleAdapter } from './llm/compatible.ts';
  import { PRESETS, endpointName, isLoopback, keyIdOf, pointsToOpenRouter, recipientOf } from './providers/endpoints.ts';
  import type { Endpoint } from './providers/endpoints.ts';
  import { createEndpointStore } from './state/endpoints.ts';
  import type { EndpointState } from './state/endpoints.ts';
  import { loopbackDenied, testEndpoint } from './providers/endpointTest.ts';
  import { CHANNEL, createOpenRouterConnect } from './providers/openrouter.ts';
  import type { ChannelLike as ConnectChannel, PopupLike } from './providers/openrouter.ts';
  import type { ConnectStatus } from './ui/EndpointsSection.svelte';
  import { PROVIDER_NAMES } from './providers/info.ts';
  import { testKey } from './providers/keyTest.ts';
  import type { FetchLike } from './providers/keyTest.ts';
  import Toasts from './ui/Toasts.svelte';
  import EngineBanner from './ui/EngineBanner.svelte';
  import GenerateMode from './ui/GenerateMode.svelte';
  import PerformMode from './ui/PerformMode.svelte';
  import type { Draft } from './ui/draft.ts';
  import type { ViewMode } from './ui/viewMode.ts';
  import { createModWheel } from './state/modWheel.ts';
  import TopBar from './ui/TopBar.svelte';
  import LibraryRail from './ui/LibraryRail.svelte';
  import LibraryBanner from './ui/LibraryBanner.svelte';
  import SettingsScreen from './ui/SettingsScreen.svelte';
  import type { Section } from './ui/SettingsScreen.svelte';
  import NoKeyBanner from './ui/NoKeyBanner.svelte';
  import ShareDialog from './ui/ShareDialog.svelte';
  import SharedBanner from './ui/SharedBanner.svelte';
  import ImportSummaryBanner from './ui/ImportSummaryBanner.svelte';
  import { download } from './ui/download.ts';
  import { reasonText } from './ui/reasons.ts';
  import { decodeShare, REASONS, SHARE_PREFIX } from './library/transfer.ts';
  import type { PluginLibrary } from './library/plugin-storage.ts';
  import type { PluginSettings } from './engine/pluginSettings.ts';
  import { memoryKeyStorage } from './engine/pluginKeys.ts';
  import type { KeysWhere, PluginKeys } from './engine/pluginKeys.ts';
  import { pasteWorksIn } from './engine/pluginPlatform.ts';
  import { createPluginMidi } from './state/pluginMidi.ts';
  import type { PluginMidi } from './state/pluginMidi.ts';
  import { keepHistory } from './state/historyKeeping.ts';
  import type { ImportSummary } from './library/library.ts';
  import type { PatchJson } from '@otomancer/schema';
  import type { Provenance } from './library/entry.ts';
  import type { RefineSource } from './llm/refine.ts';

  // The UI reaches the engine only through EngineHost.
  // `plugin` is set only by the Plugin's window (docs/plugin-window.md): the app opens in Perform mode with the Patch the instance
  // holds. Its provider keys are the instance's (keychain or private file, never the page's storage), and a Generation a closed window
  // cancelled comes back as `interrupted`. Without it this is the web app, unchanged.
  // `library` is the Library the Plugin keeps on disk for every instance (ADR 0004), with `save`, which writes an export where the user can find it.
  let { host, plugin }: { host: EngineHost; plugin?: { readonly initial: PatchJson; readonly library: PluginLibrary; readonly settings: PluginSettings; readonly keys: PluginKeys; readonly interrupted: string | null; readonly undo: string | null; readonly morph: { readonly b: PatchJson; readonly position: number } | null } } = $props();
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  const inPlugin = plugin !== undefined;

  let snapshot = $state<EngineSnapshot>({ status: 'idle', activeVoices: 0, peak: 0, effective: [], pattern: noPattern });

  // In the Plugin the settings are one file per machine, shared by every instance (docs/plugin-midi.md); the web app's are in localStorage.
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  const settingsStorage = plugin ? plugin.settings.storage : browserEnvironment().storage;

  // The app owns the current Patch; Init (a factory Patch, through validation) is where it starts.
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const store = createPatchStore({
    host,
    definition,
    initial: plugin?.initial ?? loadInit().patch,
    // The Plugin has no tempo lock: the Plugin host's tempo always wins.
    tempoLock: !inPlugin && settingsStorage !== null && loadSettings(settingsStorage).tempoLock === true,
    onTempoLockChange: (tempoLock) => settingsStorage !== null && updateSettings(settingsStorage, { tempoLock }),
  });
  // The Plugin keeps the undo stack for the next window (docs/plugin-window.md, Editor and undo): taken back now, handed over at every change.
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  if (plugin) {
    keepHistory(store, (text) => host.saveUndo?.(text)); // bound first: a restore that adds a step is handed back too
    if (plugin.undo !== null) store.restoreHistory(plugin.undo);
  }
  let patchState = $state(store.state);

  // The computer keyboard (docs/input.md): shared octave and velocity, the hold layer and the key behaviour.
  const saved = settingsStorage !== null ? loadSettings(settingsStorage) : null;
  const input = createKeyboardInput({
    initial: { octave: saved?.octave, velocity: saved?.velocity, keyLabels: saved?.keyLabels },
    onChange: (changes) => settingsStorage !== null && updateSettings(settingsStorage, changes),
  });
  let inputState = $state(input.state);
  let layout = $state<LayoutMapLike | null>(null);
  let focusKeysTo = $state<KeysTo>('notes');

  // The two modes are views over the same state (docs/ui.md, Two modes). Generate is the start-up default.
  let mode = $state<ViewMode>(inPlugin ? 'perform' : 'generate');
  let sheetOpen = $state(false);
  let drawerOpen = $state(false);
  let draft = $state<Draft>({ text: '', mode: 'new', count: 1, describeB: '' });
  /** The Reference image attached in Generate mode: the prepared copy, in memory only. */
  let attachedImage = $state.raw<PreparedImage | null>(null);
  const keysTo = $derived(sheetOpen ? 'typing' : focusKeysTo);
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const wheel = createModWheel(host);
  let wheelValue = $state(wheel.value);
  let refusedByKeys = $state(false);
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const hold = createHoldState({
    noteOn: (note, velocity) => host.noteOn(note, velocity),
    noteOff: (note) => host.noteOff(note),
    allNotesOff: () => host.allNotesOff(),
  });
  // The Library (docs/library.md): factory Patches merged with the user's entries in IndexedDB. The rail's filter and search
  // live here because ← / → step through what the rail shows.
  function libraryEnvironment(): LibraryEnvironment {
    const guard = <T,>(get: () => T | undefined): T | null => {
      try {
        return get() ?? null;
      } catch {
        return null; // reading these can throw when storage is blocked
      }
    };
    const idb = guard(() => (typeof indexedDB === 'undefined' ? undefined : indexedDB));
    const openChannel = typeof BroadcastChannel === 'undefined' ? null : () => new BroadcastChannel('otomancer-library') as unknown as ChannelLike;
    return {
      // The Plugin's Library is files on disk, shared by every instance (ADR 0004), reached through the bridge.
      storage: plugin ? plugin.library.storage : idb ? () => indexedDbStorage(idb, openChannel) : null,
      local: plugin ? plugin.library.local : settingsStorage,
      storageManager: guard(() => (typeof navigator === 'undefined' ? undefined : navigator.storage)),
    };
  }
  // Factory text follows the UI language: the same Patches, shown (and sent out) with their translated texts.
  const library = createLibrary(libraryEnvironment(), localizedFactory(i18n.language));
  let factoryLanguage = i18n.language;
  $effect(() => {
    const language = i18n.language;
    if (language === factoryLanguage) return; // the Library was created in this language
    factoryLanguage = language;
    library.setFactory(localizedFactory(language));
  });
  let libraryState = $state(library.state);
  let filter = $state<Filter>('all');
  let query = $state('');
  /** The Library entry the current Patch was loaded from or saved as; `null` for a new sound. */
  // The Plugin's window does not know which entry the instance's Patch came from, if any.
  let currentId = $state<string | null>(inPlugin ? null : 'factory:init');
  let evictedDismissed = $state(false);
  /** The skipped files the player dismissed the banner for: a different list shows it again. */
  let skippedDismissed = $state('');
  let settingsOpen = $state(false);
  let settingsSection = $state<Section>('providers');
  function openSettings(section: Section) {
    settingsSection = section;
    settingsOpen = true;
  }

  // Provider keys (docs/privacy.md): their own `keys` object, apart from the Settings object and the Library.
  function browserKeyStorage(area: 'localStorage' | 'sessionStorage'): KeyStorage | null {
    try {
      return typeof window === 'undefined' ? null : window[area];
    } catch {
      return null; // reading these can throw when storage is blocked
    }
  }
  // In the Plugin the remembered keys are the instance's, and a key not remembered lives in the page's memory only (docs/privacy.md, Plugin).
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  const keyEnvironment = plugin ? { local: plugin.keys.storage, session: memoryKeyStorage() } : { local: browserKeyStorage('localStorage'), session: browserKeyStorage('sessionStorage') };
  const keyStore = createKeyStore(keyEnvironment);
  let keyState = $state(keyStore.state);
  // "Connect with OpenRouter" (docs/privacy.md, OpenRouter connect).
  const connect = createOpenRouterConnect({
    // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
    appUrl: plugin ? 'http://localhost/' : new URL(import.meta.env.BASE_URL, window.location.origin).href, // the Plugin cannot connect (no pop-up, no address bar): the module only needs a valid base
    // Not `noopener`, which would hide a blocked popup; the module cuts `opener` itself.
    open: () => window.open('', '_blank', 'popup,width=600,height=760') as PopupLike | null,
    navigate: (url) => window.location.assign(url),
    openChannel: () => new BroadcastChannel(CHANNEL) as unknown as ConnectChannel,
    session: {
      getItem: (k) => keyEnvironment.session?.getItem(k) ?? null,
      setItem: (k, v) => keyEnvironment.session?.setItem(k, v),
      removeItem: (k) => keyEnvironment.session?.removeItem(k),
    },
    fetchFn: (url, init) => fetch(url, init),
    onKey: (id, key, remember) => {
      connecting = null;
      // Only for an endpoint that still points at OpenRouter.
      const target = endpointStore.find(id);
      if (!target || !pointsToOpenRouter(target)) return;
      openSettings('providers');
      void testSavedEndpoint(id, key, remember);
    },
    onFailure: (reason) => {
      const id = connecting?.id ?? endpointStore.state.endpoints.find((e) => PRESETS[e.preset].connects)?.id;
      if (id === undefined) return;
      connecting = { id, status: reason };
      openSettings('providers');
    },
  });
  function startConnect(id: string, remember: boolean) {
    connecting = { id, status: connect.start(id, remember) };
  }
  function cancelConnect() {
    connect.cancel();
    connecting = null;
  }
  const providerFetch: FetchLike = (url, init) => fetch(url, init);

  // Saved OpenAI-compatible endpoints (docs/privacy.md, Providers and endpoints).
  const endpointStore = createEndpointStore({
    keys: keyStore,
    initial: saved?.endpoints ?? [],
    save: (endpoints) => settingsStorage !== null && updateSettings(settingsStorage, { endpoints }),
    test: async (target, key) => {
      const result = await testEndpoint(target, key, providerFetch);
      return result.kind === 'network' && isLoopback(target.baseUrl) ? { ...result, denied: await loopbackDenied(navigator.permissions) } : result;
    },
    uuid: () => crypto.randomUUID(),
  });
  let endpointState = $state.raw<EndpointState>(endpointStore.state);
  const endpoints = $derived(endpointState.endpoints);
  // svelte-ignore state_referenced_locally: the store never changes for the life of the app
  endpointStore.subscribe((s) => (endpointState = s));
  let connecting = $state.raw<ConnectStatus | null>(null);

  // The active provider is a first-party one or a saved endpoint, by id.
  let activeProvider = $state<string>(saved?.provider ?? DEFAULT_PROVIDER);
  let chosenModels = $state.raw<Readonly<Record<string, string>>>(saved?.models ?? {});
  const defaultModel = (e: Endpoint | undefined): string => (e && PRESETS[e.preset].defaultModel) ?? '';
  const modelFor = (id: string): string => chosenModels[id] ?? (isProvider(id) ? DEFAULT_MODEL[id] : defaultModel(endpointStore.find(id)));
  const shownModels = $derived<Readonly<Record<string, string>>>({
    ...Object.fromEntries(endpoints.filter((e) => defaultModel(e) !== '').map((e) => [e.id, defaultModel(e)])),
    ...chosenModels,
  });
  const providerName = (id: string): string => {
    if (isProvider(id)) return PROVIDER_NAMES[id];
    const target = endpoints.find((e) => e.id === id);
    return target ? endpointName(target, t(m.endpoints_preset_custom)) : id;
  };
  /** Where a Reference image would go: whom to name beside it, whether it stays on this computer, and whether the adapter takes images. */
  const imageTarget = $derived.by(() => {
    const target = endpoints.find((e) => e.id === activeProvider);
    if (target) return { name: recipientOf(target), local: isLoopback(target.baseUrl), images: createCompatibleAdapter({ baseUrl: target.baseUrl }, target.preset, streamFetch).capabilities.images };
    if (!isProvider(activeProvider)) return { name: activeProvider, local: false, images: false };
    return { name: PROVIDER_NAMES[activeProvider], local: false, images: createAdapter(activeProvider, {}, streamFetch).capabilities.images };
  });
  /** Why Generation is off for the active provider, or null. */
  const generationOff = $derived.by((): 'nokey' | 'nomodel' | null => {
    const target = endpoints.find((e) => e.id === activeProvider);
    if (!keyState.entries[target ? keyIdOf(target) : activeProvider] && (target === undefined || PRESETS[target.preset].keyRequired)) return 'nokey';
    return target !== undefined && !defaultModel(target) && !chosenModels[target.id] ? 'nomodel' : null;
  });
  function chooseProvider(provider: string) {
    activeProvider = provider;
    if (settingsStorage !== null) updateSettings(settingsStorage, { provider });
  }
  function chooseModel(provider: string, id: string) {
    const trimmed = id.trim();
    const { [provider]: _dropped, ...rest } = chosenModels;
    chosenModels = trimmed === '' ? rest : { ...rest, [provider]: trimmed };
    if (settingsStorage !== null) updateSettings(settingsStorage, { models: chosenModels });
  }
  function removeEndpoint(id: string) {
    if (connecting?.id === id) cancelConnect();
    chooseModel(id, '');
    endpointStore.remove(id);
    if (activeProvider === id) chooseProvider(DEFAULT_PROVIDER);
  }
  async function testSavedEndpoint(id: string, key: string, remember: boolean) {
    const result = await endpointStore.test(id, key, remember);
    // A local runtime has no default model: take the first installed one, which the menu can change.
    if (result?.kind === 'ok' && !defaultModel(endpointStore.find(id)) && !chosenModels[id] && result.models[0]) chooseModel(id, result.models[0]);
  }
  async function saveKey(provider: Provider, key: string, remember: boolean) {
    const trimmed = key.trim();
    keyStore.set(provider, trimmed, { remember });
    return testKey(provider, trimmed, providerFetch);
  }
  async function retestKey(provider: Provider) {
    const key = keyStore.get(provider);
    return key === null ? ({ kind: 'rejected' } as const) : testKey(provider, key, providerFetch);
  }
  /** Another tab (or, in the Plugin, another instance) changed the endpoints or the models: follow, so a key is never sent to an older URL. */
  function adoptProviderSettings() {
    if (settingsStorage === null) return;
    const stored = loadSettings(settingsStorage);
    endpointStore.adopt(stored.endpoints ?? []);
    chosenModels = stored.models ?? {};
    if (!isProvider(activeProvider) && !endpointStore.find(activeProvider)) activeProvider = DEFAULT_PROVIDER;
  }
  // Where the keys are kept (the keychain or the private file), for Settings › Privacy in the Plugin.
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  let keysWhere = $state<KeysWhere | null>(plugin?.keys.where() ?? null);
  const visible = $derived(visibleItems(libraryState.items, filter, query));

  // Generation (docs/generation-contract.md): the calls run here, on the main thread, with async `fetch`; audio keeps playing.
  const streamFetch: StreamFetch = (url, init) => fetch(url, init);
  // svelte-ignore state_referenced_locally: the store and the library never change for the life of the app
  let unconstrainedModels: readonly string[] = saved?.unconstrainedModels ?? [];
  const forceUnconstrained = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('unconstrained');
  const generator = createGenerator({
    library,
    store,
    morph: { engaged: () => morph.state.engaged, setB: (b) => morph.setB(b) },
    uiLanguage: () => languageName(i18n.language),
    resolve: () => {
      const target = endpointStore.find(activeProvider);
      const key = keyStore.get(target ? keyIdOf(target) : activeProvider);
      const model = modelFor(activeProvider);
      // Unconstrained JSON mode: a model remembered as rejecting the schema, or the debug flag `?unconstrained`.
      const unconstrained = forceUnconstrained || unconstrainedModels.includes(`${activeProvider}/${model}`);
      if (target) {
        if ((key === null && PRESETS[target.preset].keyRequired) || model === '') return null;
        const adapter = createCompatibleAdapter({ baseUrl: target.baseUrl, ...(key !== null ? { apiKey: key } : {}) }, target.preset, streamFetch);
        // The record names the preset, never the URL.
        return { adapter, provider: target.preset, model, unconstrained, rememberAs: target.id, local: isLoopback(target.baseUrl) };
      }
      if (key === null || !isProvider(activeProvider)) return null;
      return { adapter: createAdapter(activeProvider, { apiKey: key }, streamFetch), provider: activeProvider, model, unconstrained };
    },
    onSchemaRejected: (provider, model) => {
      const key = `${provider}/${model}`;
      if (unconstrainedModels.includes(key)) return;
      unconstrainedModels = [...unconstrainedModels, key];
      if (settingsStorage !== null) updateSettings(settingsStorage, { unconstrainedModels });
    },
    onLoaded: (entry) => (currentId = entry.id),
    // The level correction on the LLM path: measured with the same WASM core the sound is played with.
    // The Plugin's page carries no WASM core, so its Variations are shown as they came (docs/plugin-window.md, Generation).
    // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
    ...(plugin ? {} : { levelling: createLevelling({ loadModule: async () => WebAssembly.compile(await (await fetch(`${import.meta.env.BASE_URL}otomancer_core.wasm`)).arrayBuffer()) }) }),
  });
  // A Generation the last window was running when it closed was cancelled with it: shown as interrupted (docs/plugin-window.md).
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  const interruptedNote = plugin?.interrupted ? parseRunningNote(plugin.interrupted) : null;
  if (interruptedNote) generator.restoreInterrupted(interruptedNote);
  /** The Plugin's instance keeps which Generation is running, so a closed window can say it was interrupted. */
  let runningNoted = false;
  function noteRunning(s: GeneratorState) {
    if (!plugin || s.running === runningNoted) return;
    runningNoted = s.running;
    host.saveRunning?.(s.running ? runningNote(s.turns.find((turn) => turn.status === 'running') ?? s.turns.at(-1)!) : null);
  }
  let generatorState = $state<GeneratorState>(generator.state);

  // Morph (docs/ui.md, Morph tab): the app owns A, B and the position; the core blends.
  // svelte-ignore state_referenced_locally: the host never changes for the life of the app
  const morph = createMorph({ host, store, definition, addCapture: (entry) => library.addEntry(entry) });
  // A project reopened mid-Morph: the instance holds A, B, the engagement and the position, so nothing is sent (docs/plugin-window.md).
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  if (plugin?.morph) {
    morph.restore({ a: sourceOfPatch(store.state.patch), b: sourceOfPatch(plugin.morph.b), position: plugin.morph.position });
  }
  let morphState = $state<MorphState>(morph.state);
  const morphEngaged = () => morph.state.engaged;
  /** Loading another Patch is refused while Morph is engaged. Returns true when the caller must stop. */
  function refuseWhileMorphing(): boolean {
    if (!morphEngaged()) return false;
    toasts.show(t(m.library_morph_refused));
    return true;
  }
  const currentItem = $derived(libraryState.items.find((i) => i.id === currentId) ?? null);

  function loadFromLibrary(id: string) {
    if (refuseWhileMorphing()) return;
    const result = library.read(id);
    const name = libraryState.items.find((i) => i.id === id)?.name ?? '';
    if (!result.ok) {
      if (result.reason !== 'missing') toasts.show(result.reason === 'newer' ? t(m.library_newer_version, { name }) : t(m.library_unreadable, { name }));
      return;
    }
    store.loadPatch(result.patch);
    currentId = id;
  }
  function newSound() {
    if (refuseWhileMorphing()) return;
    store.loadPatch(loadInit().patch);
    currentId = null;
  }
  async function saveToLibrary() {
    if (refuseWhileMorphing()) return;
    const item = await library.saveEdit(store.state.patch, currentId);
    store.markSaved();
    currentId = item.id;
    toasts.show(t(m.library_saved, { name: item.name }));
  }
  function stepLibrary(direction: -1 | 1) {
    const step = stepTarget(visible, currentId, direction, morphEngaged());
    if (step.kind === 'load') loadFromLibrary(step.item.id);
    else if (step.kind === 'refused') toasts.show(t(m.library_morph_refused));
  }
  function deleteEntry(id: string) {
    void library.remove(id);
    if (id === currentId) currentId = null; // the sound stays loaded; it just has no entry any more
  }
  /** Downloads the whole Library as a backup (also what "Export now" offers after a failed write). */
  async function exportNow() {
    const text = await library.backup();
    if (!plugin) return download('otomancer-library.json', text);
    try {
      toasts.show(t(m.export_saved, { path: await plugin.library.save('otomancer-library.json', text) }));
    } catch {
      toasts.show(t(m.export_failed));
    }
  }

  // An edited, unsaved sound is not the Library entry it came from: it takes neither its id nor its provenance as a parent.
  const currentSource = (): MorphSource => {
    const entry = store.state.edited ? null : currentItem;
    return { id: entry?.id ?? null, name: currentItem?.name ?? store.state.patch.name, patch: store.state.patch, provenance: entry?.provenance ?? {} };
  };
  /**
   * What a Refinement starts from: B while Morph is engaged, else the current Patch. An unsaved edit is not the entry it
   * came from, so it brings no Prompt (only the Patch and the name); a factory Patch brings the Macro names the user sees.
   */
  function refineSource(): RefineSource | null {
    if (morph.state.engaged) {
      const b = morph.state.b;
      if (!b) return null;
      const row = libraryState.items.find((i) => i.id === b.id);
      return { entryId: b.id, name: b.name, patch: b.patch, provenance: b.provenance, ...(row?.factory ? { macroNames: row.macroNames } : {}) };
    }
    const entry = store.state.edited ? null : currentItem;
    return {
      entryId: entry?.id ?? null,
      name: currentItem?.name ?? store.state.patch.name,
      patch: store.state.patch,
      provenance: entry?.provenance ?? {},
      ...(entry?.factory ? { macroNames: entry.macroNames } : {}),
    };
  }
  function engageMorph() {
    morph.engage(currentSource());
  }
  function useAsB(id: string) {
    const result = library.read(id);
    const item = libraryState.items.find((i) => i.id === id);
    if (!result.ok || !item) {
      if (item && result.ok === false && result.reason !== 'missing') toasts.show(result.reason === 'newer' ? t(m.library_newer_version, { name: item.name }) : t(m.library_unreadable, { name: item.name }));
      return;
    }
    morph.setB({ id, name: item.name, patch: result.patch, provenance: item.provenance });
  }
  async function captureMorph() {
    const outcome = await morph.capture();
    if (!outcome) return;
    currentId = outcome.item.id;
    toasts.show(t(m.morph_captured, { name: outcome.item.name }));
    outcome.dropped.forEach((count, i) => count > 0 && toasts.show(t(m.morph_dropped, { name: macroName(i), count })));
  }
  async function leaveMorph() {
    const was = morph.state.position;
    await morph.leave();
    // What was heard is a new sound that is not in the Library; at position 0 the Patch is A as before.
    if (was > 0 && !morph.state.engaged) currentId = null;
  }

  // Sharing and import (docs/library.md, Export and import and Share via URL).
  let shareOpen = $state(false);
  /** A rail row being shared instead of the current sound. */
  let rowShare = $state<{ patch: PatchJson; provenance: Provenance } | null>(null);
  function shareRow(id: string) {
    const result = library.read(id);
    const item = libraryState.items.find((i) => i.id === id);
    if (!result.ok || !item) return;
    rowShare = { patch: result.patch, provenance: item.provenance };
    shareOpen = true;
  }
  let shared = $state<{ patch: PatchJson; provenance: Provenance | undefined } | null>(null);
  let importSummary = $state<ImportSummary | null>(null);
  /** The Patch as it leaves the app: the current Library label's name is written into the outgoing copy. */
  const outgoing = $derived(currentItem ? { ...patchState.patch, name: currentItem.name } : patchState.patch);

  /** Reads the fragment, clears it at once, then decodes, validates and loads the Patch. A bad link changes nothing. */
  async function openShareLink(fragment = window.location.hash) {
    if (!fragment.startsWith(`#${SHARE_PREFIX}`)) return;
    if (!plugin) history.replaceState(null, '', window.location.pathname + window.location.search);
    const result = await decodeShare(fragment);
    if (!result.ok) {
      toasts.show(t(m.shared_invalid, { reason: reasonText(result.reason) }));
      return;
    }
    if (refuseWhileMorphing()) return;
    store.loadPatch(result.patch);
    currentId = null;
    shared = { patch: result.patch, provenance: result.provenance };
  }
  /** The Plugin's window has no address bar: a share link is pasted, and its fragment opens as it would in the web app. */
  async function openPastedLink(text: string) {
    const fragment = text.includes('#') ? text.slice(text.indexOf('#')).trim() : `#${text.trim()}`;
    if (!fragment.startsWith(`#${SHARE_PREFIX}`)) {
      toasts.show(t(m.shared_invalid, { reason: reasonText(REASONS.unknownLink) }));
      return;
    }
    await openShareLink(fragment);
  }
  async function saveShared() {
    if (!shared) return;
    const { patch, provenance } = shared;
    const result = await library.importPatch(patch, provenance);
    shared = null;
    const item = libraryState.items.find((i) => i.id === result.selectedId);
    if (!item) return;
    if (result.imported > 0) toasts.show(t(m.shared_saved, { name: item.name }));
    else toasts.show(t(m.shared_present, { name: item.name }));
    // The loaded Patch is still the shared one unless it was edited since.
    if (!store.state.edited) {
      currentId = item.id;
    }
  }
  async function importFiles(files: File[]) {
    let total: ImportSummary = { imported: 0, alreadyPresent: 0, rejected: [], selectedId: null };
    for (const file of files) {
      let text: string;
      try {
        text = await file.text();
      } catch {
        total = { ...total, rejected: [...total.rejected, { name: file.name, reason: t(m.import_unreadable, { name: file.name }) }] };
        continue;
      }
      const r = await library.importText(text, file.name);
      total = {
        imported: total.imported + r.imported,
        alreadyPresent: total.alreadyPresent + r.alreadyPresent,
        rejected: [...total.rejected, ...r.rejected],
        selectedId: r.selectedId ?? total.selectedId,
      };
    }
    importSummary = total;
    // A single Patch is loaded: the new entry, or the existing one with the same sound.
    if (files.length === 1 && total.selectedId !== null) loadFromLibrary(total.selectedId);
  }

  const focusComposer = () => document.querySelector<HTMLElement>('[data-prompt-composer]')?.focus();
  /** Keys now go elsewhere, with or without a focus event: update the indicator and release computer-held notes. */
  function keysMoved() {
    const target = targetOf(document.activeElement);
    focusKeysTo = controller.keysGoTo(target);
    controller.focusMoved(target);
  }
  async function openSheet() {
    drawerOpen = false;
    sheetOpen = true;
    keysMoved();
    await tick();
    focusComposer();
  }
  async function closeSheet() {
    sheetOpen = false;
    await tick();
    keysMoved();
  }
  /** Changes only the view: sound and state stay as they are. */
  function setMode(next: ViewMode) {
    if (next === mode) return;
    // A slider being dragged goes away with its view: not every browser tells it that the drag ended.
    store.endGesture();
    mode = next;
    drawerOpen = false;
    void closeSheet();
  }

  const refineName = $derived(morphState.engaged ? (morphState.b?.name ?? null) : (currentItem?.name ?? patchState.patch.name));
  const ongenerate = (prompt: string, count: number, image?: PreparedImage) => void generator.generate(prompt, count, image ? { mediaType: image.mediaType, data: image.data } : undefined, image?.thumbnail);
  const onrefine = (instruction: string, count: number) => {
    const source = refineSource();
    if (source) void generator.refine(source, instruction, count);
  };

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
    // Enter: the Prompt sheet in Perform mode, the composer in Generate mode (docs/input.md).
    focusPrompt: () => (inPlugin ? undefined : mode === 'perform' ? void openSheet() : focusComposer()),
    toggleMode: () => setMode(mode === 'generate' ? 'perform' : 'generate'),
    promptSheetOpen: () => sheetOpen,
    computerKeys: !inPlugin,
    stepLibrary,
    canPlay: () => snapshot.status === 'ready',
    onRefused: () => {
      void host.resume();
      refusedByKeys = true;
    },
  });
  $effect(() => {
    if (snapshot.status === 'ready') refusedByKeys = false;
  });

  // MIDI (docs/input.md): the connection brings raw messages in, `midi` interprets them and owns learn and pickup.
  const toasts = createToasts();
  let toastList = $state(toasts.list);
  const macroName = (i: number) => store.state.patch.macros[i]!.name || t(m.macro_default_name, { n: i + 1 });
  const targetName = (i: number) => (i === MORPH_TARGET ? t(m.morph_position_label) : macroName(i));
  const noticeText = (n: MidiNotice) =>
    n.kind === 'moved' ? t(m.midi_moved, { cc: n.cc, from: targetName(n.from), to: targetName(n.to) }) : t(m.midi_reserved, { cc: n.cc });
  // In the Plugin the controller is heard by the instance, which applies the bindings with pickup whether or not this window is open;
  // the window only learns them (docs/plugin-midi.md).
  // svelte-ignore state_referenced_locally: the Plugin options never change for the life of the app
  const midi = plugin
    ? createPluginMidi({
        bindings: saved?.midiBindings ?? defaultBindings(),
        arm: (target) => plugin.settings.learn.arm(target),
        onBindingsChange: (midiBindings) => settingsStorage !== null && updateSettings(settingsStorage, { midiBindings }),
        notify: (n) => toasts.show(noticeText(n)),
      })
    : createMidiInput({
        hold,
        engine: { pitchBend: (v) => host.pitchBend(v), modWheel: (v) => wheel.set(v) },
        macros: { get: (i) => store.state.patch.macros[i]!.value, set: (i, v) => store.setMacroPosition(i, v) },
        morph: { engaged: () => morph.state.engaged, get: () => morph.state.position, set: (v) => morph.setPosition(v) },
        bindings: saved?.midiBindings ?? defaultBindings(),
        onBindingsChange: (midiBindings) => settingsStorage !== null && updateSettings(settingsStorage, { midiBindings }),
        notify: (n) => toasts.show(noticeText(n)),
      });
  const connection = createMidiConnection({
    env: inPlugin ? {} : browserMidiEnvironment(), // the Plugin's controllers come through the Plugin host, not WebMIDI
    preferred: saved?.midiDevice ?? null,
    onMessage: (id, data) => midi.handle(id, data),
    onConnected: (d) => toasts.show(t(m.midi_connected, { name: d.name })),
    onDisconnected: (d) => {
      midi.deviceDisconnected(d.id);
      if (connection.state.preferred === null || connection.state.preferred === d.id) toasts.show(t(m.midi_disconnected, { name: d.name }));
    },
  });
  let midiState = $state(midi.state);
  let connState = $state(connection.state);
  const midiView = $derived(
    plugin
      ? { bindings: midiState.bindings, learning: midiState.learning, enabled: true, ghosts: midiState.bindings.map(() => null) }
      : connState.available
      ? {
          bindings: midiState.bindings,
          learning: midiState.learning,
          enabled: connState.status === 'on',
          // Reading `midiState` re-runs this on every message, so the ghost follows the controller.
          ghosts: midiState.bindings.map((_, i) => midi.ghost(i, i === MORPH_TARGET ? morphState.position : patchState.patch.macros[i]!.value)),
        }
      : null,
  );
  function preferDevice(id: string | null) {
    const before = connection.state.devices;
    connection.setPreferred(id);
    for (const d of before) if (!connection.state.devices.some((x) => x.id === d.id)) midi.deviceDisconnected(d.id);
    if (settingsStorage !== null) updateSettings(settingsStorage, { midiDevice: id ?? undefined });
  }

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
    const unsubscribeMorph = morph.subscribe((s) => (morphState = s));
    // A restarted engine knows nothing of a Morph in progress: send B, the engagement and the position again.
    let wasReady = host.snapshot.status === 'ready';
    const unsubscribeResync = host.subscribe((s) => {
      const ready = s.status === 'ready';
      if (ready && !wasReady && !inPlugin) morph.resync(); // the Plugin's instance holds the Morph, whatever the window does
      wasReady = ready;
    });
    const unsubscribeLibrary = library.subscribe((s) => (libraryState = s));
    const unsubscribeGenerator = generator.subscribe((s) => {
      generatorState = s;
      noteRunning(s);
    });
    void library.open();
    void openShareLink();
    const onHashChange = () => void openShareLink();
    window.addEventListener('hashchange', onHashChange);
    const unsubscribe = host.subscribe((s) => (snapshot = s));
    // Every new engine (first start or restart) is loaded from the app's current Patch, edits made meanwhile included.
    const unbindEngine = bindEngineToStore(host, store);
    // Changes made outside the app (none on the web) reach the state through the host.
    const unbindOutside = bindOutsideChanges(host, { store, morph, definition });
    // A Patch loaded by the Plugin host is not the Library entry that was current.
    const unbindEntry = host.onOutsideChange((change) => change.kind === 'patch' && (currentId = null));
    const unsubscribeInput = input.subscribe((s) => (inputState = s));
    const unsubscribeWheel = wheel.subscribe((v) => (wheelValue = v));
    // A new engine starts with the wheel down: send it where the wheel is.
    let engineWasReady = false;
    const unsubscribeWheelResync = host.subscribe((s) => {
      if (s.status === 'ready' && !engineWasReady && wheel.value > 0) wheel.resync();
      engineWasReady = s.status === 'ready';
    });
    const unsubscribeMidi = midi.subscribe((s) => (midiState = s));
    // The Plugin's settings are shared by every instance: what another one saved (bindings, language) shows here without being written back.
    const unsubscribePluginSettings = plugin
      ? [
          plugin.settings.learn.onLearned((target, cc, reserved) => (midi as PluginMidi).learned(target, cc, reserved)),
          plugin.settings.onChanged(() => {
            (midi as PluginMidi).adopt(loadSettings(plugin.settings.storage).midiBindings ?? defaultBindings());
            i18n.followStorage(plugin.settings.storage);
            adoptProviderSettings(); // the endpoints, the active provider and the models are shared too; the keys are read when a window opens
          }),
          plugin.keys.onFailure(() => toasts.show(t(m.keys_save_failed))),
          plugin.keys.onWhere((where) => (keysWhere = where)),
        ]
      : [];
    const unsubscribeConnection = connection.subscribe((s) => (connState = s));
    const unsubscribeToasts = toasts.subscribe((l) => (toastList = l));
    if (interruptedNote) toasts.show(t(m.turn_interrupted));
    if (plugin?.keys.readFailed) toasts.show(t(m.keys_read_failed)); // the saved keys exist but could not be read: the instance does not save over them
    // Several tabs: another tab saving or forgetting a key reaches this one through the `storage` event.
    const unsubscribeKeys = keyStore.subscribe((s) => (keyState = s));
    // A same-tab OpenRouter connect comes back here with its code.
    if (!plugin) void connect.resume();
    const onStorage = (e: StorageEvent) => {
      // Another tab changed the endpoints: follow, so a key saved there is never sent to this tab's older URL.
      if (e.key === SETTINGS_KEY) adoptProviderSettings();
      keyStore.handleStorageEvent(e);
    };
    window.addEventListener('storage', onStorage);
    void connection.reconnectIfGranted();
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
      focusKeysTo = controller.keysGoTo(target);
      controller.focusMoved(target);
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = targetOf(e.relatedTarget);
      const goesTo = controller.keysGoTo(target);
      // Removing a focused control (a mode switch) fires this while Svelte renders, where state cannot be written.
      queueMicrotask(() => (focusKeysTo = goesTo));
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
      unbindOutside();
      unbindEntry();
      unsubscribeStore();
      unsubscribeMorph();
      unsubscribeResync();
      unsubscribeLibrary();
      unsubscribeGenerator();
      window.removeEventListener('hashchange', onHashChange);
      library.close();
      unsubscribeInput();
      unsubscribeWheel();
      unsubscribeWheelResync();
      unsubscribeMidi();
      for (const off of unsubscribePluginSettings) off();
      unsubscribeConnection();
      unsubscribeToasts();
      unsubscribeKeys();
      connect.cancel();
      window.removeEventListener('storage', onStorage);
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

<!-- A file dropped anywhere the composer does not take it must not make the browser open it and leave the app. -->
<svelte:window
  ondragover={(e) => Array.from(e.dataTransfer?.types ?? []).includes('Files') && e.preventDefault()}
  ondrop={(e) => Array.from(e.dataTransfer?.types ?? []).includes('Files') && e.preventDefault()}
/>

<TopBar
  {store}
  state={patchState}
  {snapshot}
  {keysTo}
  midi={connState.available ? { devices: connState.devices.map((d) => d.name), activity: midiState.activity } : null}
  onmidi={() => openSettings('midi')}
  favourite={currentItem?.favourite ?? null}
  onfavourite={() => currentItem && void library.setFavourite(currentItem.id, !currentItem.favourite)}
  onsave={() => void saveToLibrary()}
  onshare={() => {
    rowShare = null;
    shareOpen = !shareOpen;
  }}
  onsettings={() => (settingsOpen ? (settingsOpen = false) : openSettings('providers'))}
  morph={morphState.engaged ? { position: morphState.position } : null}
  {mode}
  onmode={setMode}
  plugin={inPlugin}
  onstep={stepLibrary}
  onlibrary={() => (drawerOpen = !drawerOpen)}
/>
{#if settingsOpen}
  <SettingsScreen
    bind:section={settingsSection}
    sections={inPlugin ? ['providers', 'midi', 'language', 'privacy'] : undefined}
    plugin={inPlugin}
    {keysWhere}
    status={() => library.storageStatus()}
    providers={{
      plugin: inPlugin,
      keys: keyState,
      provider: activeProvider,
      models: shownModels,
      onprovider: chooseProvider,
      onmodel: chooseModel,
      onsave: saveKey,
      ontest: retestKey,
      onforget: (p) => keyStore.forget(p),
      onforgetall: () => {
        keyStore.forgetAll();
        endpointStore.clearResults();
      },
      endpoints: {
        endpoints,
        results: endpointState.results,
        connecting,
        onadd: endpointStore.add,
        onedit: endpointStore.edit,
        onremove: removeEndpoint,
        onendpointtest: testSavedEndpoint,
        onforgetkey: endpointStore.forgetKey,
        onconnect: startConnect,
        onredirect: (id, remember) => void connect.redirect(id, remember),
        oncancelconnect: cancelConnect,
      },
    }}
    midi={inPlugin
      ? {
          connection: null,
          input: midiState,
          macroNames: midiState.bindings.map((_, i) => (i === MORPH_TARGET ? t(m.morph_position_label) : patchState.patch.macros[i]!.name || t(m.macro_default_name, { n: i + 1 }))),
          onenable: () => {},
          onprefer: () => {},
          onclear: (i) => midi.clearBinding(i),
          onreset: () => midi.resetBindings(),
        }
      : connState.available
      ? {
          connection: connState,
          input: midiState,
          macroNames: midiState.bindings.map((_, i) => (i === MORPH_TARGET ? t(m.morph_position_label) : patchState.patch.macros[i]!.name || t(m.macro_default_name, { n: i + 1 }))),
          onenable: () => void connection.enable(),
          onprefer: preferDevice,
          onclear: (i) => midi.clearBinding(i),
          onreset: () => midi.resetBindings(),
        }
      : null}
    onclose={() => (settingsOpen = false)}
  />
{/if}
{#if shareOpen}
  <ShareDialog
    patch={rowShare?.patch ?? outgoing}
    provenance={rowShare ? rowShare.provenance : patchState.edited ? null : (currentItem?.provenance ?? null)}
    base={window.location.origin + window.location.pathname}
    onclose={() => (shareOpen = false)}
  />
{/if}
<Toasts toasts={toastList} ondismiss={(id) => toasts.dismiss(id)} />
<main>
  {#snippet rail()}
    <LibraryRail
      items={visible}
      {filter}
      {query}
      {currentId}
      onfilter={(f) => (filter = f)}
      onquery={(q) => (query = q)}
      onnew={newSound}
      onload={loadFromLibrary}
      onrename={(id, name) => void library.rename(id, name)}
      onfavourite={(id, on) => void library.setFavourite(id, on)}
      ondelete={deleteEntry}
      onclearhistory={() => void library.clearHistory()}
      onimport={(files) => void importFiles(files)}
      onexport={() => void exportNow()}
      onopenlink={inPlugin ? (text) => void openPastedLink(text) : undefined}
      morphEngaged={morphState.engaged}
      onuseb={useAsB}
      onshare={shareRow}
      shareable={!inPlugin}
    />
  {/snippet}
  <EngineBanner {host} {snapshot} />
  {#if generationOff !== null}
    <NoKeyBanner provider={providerName(activeProvider)} reason={generationOff} onadd={() => openSettings('providers')} />
  {/if}
  <LibraryBanner writeFailed={libraryState.writeFailed} evicted={libraryState.evicted && !evictedDismissed} skipped={skippedDismissed === libraryState.skipped.join('\n') ? [] : libraryState.skipped} ondismissskipped={() => (skippedDismissed = libraryState.skipped.join('\n'))} onexport={() => void exportNow()} ondismissevicted={() => (evictedDismissed = true)} />
  {#if shared}
    <SharedBanner name={shared.patch.name} provenance={shared.provenance} onsave={() => void saveShared()} ondismiss={() => (shared = null)} />
  {/if}
  {#if importSummary}
    <ImportSummaryBanner summary={importSummary} ondismiss={() => (importSummary = null)} />
  {/if}
  <p
    class="status"
    data-testid="engine-status"
    data-status={snapshot.status}
    data-voices={snapshot.activeVoices}
    data-peak={snapshot.peak}
  >
    {statusText}
  </p>
  {#if !inPlugin}
  <p class="hint" data-testid="keyboard-hint">{t(m.keyboard_hint)}</p>
  {/if}
  {#if mode === 'generate'}
    <GenerateMode {host} {store} state={patchState} {snapshot} {hold} {input} {inputState} {layout} {refusedByKeys} plugin={inPlugin} {keysTo}
      onpanic={() => controller.panic()}
      midi={midiView}
      onlearn={(i) => (i === null ? midi.cancelLearn() : midi.startLearn(i))}
      onenablemidi={() => void connection.enable()}
      morph={morphState}
      onmorphengage={engageMorph}
      onmorphposition={(p) => morph.setPosition(p)}
      onmorphcapture={() => void captureMorph()}
      onmorphleave={() => void leaveMorph()}
      thread={generatorState}
      {generationOff}
      {refineName}
      {imageTarget}
      paste={!plugin || pasteWorksIn(navigator.userAgent)}
      drop={!plugin}
      {ongenerate}
      {onrefine}
      onselectvariation={(turnId, index) => generator.select(turnId, index)}
      onretryvariation={(turnId, index) => void generator.retry(turnId, index)}
      oncancelgeneration={() => generator.cancel()}
      onsettings={() => openSettings('providers')}
      {rail}
      bind:draft
      bind:image={attachedImage}
    />
  {:else}
    <PerformMode
      {host}
      {store}
      state={patchState}
      {snapshot}
      {hold}
      {input}
      {inputState}
      {layout}
      {refusedByKeys}
      onpanic={() => controller.panic()}
      midi={midiView}
      onlearn={(i) => (i === null ? midi.cancelLearn() : midi.startLearn(i))}
      onenablemidi={() => void connection.enable()}
      morph={morphState}
      onmorphengage={engageMorph}
      onmorphposition={(p) => morph.setPosition(p)}
      onmorphcapture={() => void captureMorph()}
      onmorphleave={() => void leaveMorph()}
      items={libraryState.items}
      onuseb={useAsB}
      thread={generatorState}
      {generationOff}
      {refineName}
      {imageTarget}
      paste={!plugin || pasteWorksIn(navigator.userAgent)}
      drop={!plugin}
      {ongenerate}
      {onrefine}
      onselectvariation={(turnId, index) => generator.select(turnId, index)}
      onretryvariation={(turnId, index) => void generator.retry(turnId, index)}
      oncancelgeneration={() => generator.cancel()}
      onsettings={() => openSettings('providers')}
      bind:draft
      bind:image={attachedImage}
      {sheetOpen}
      onopensheet={() => void openSheet()}
      onclosesheet={() => void closeSheet()}
      bind:drawerOpen
      modWheel={{ value: wheelValue, onchange: (v) => wheel.set(v) }}
      {rail}
      {keysTo}
      plugin={inPlugin}
    />
  {/if}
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
