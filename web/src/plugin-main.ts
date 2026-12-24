// The Plugin's window (docs/plugin-window.md): the same app over a bridge to the instance, which owns the state (ADR 0005).
// The window asks the instance for its Patch and Macro positions first, so the app starts from them and never from Init.
import './fonts.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { loadInit } from './factory/factory.ts';
import { webviewBridge } from './engine/pluginBridge.ts';
import { PluginEngineHost, fetchInstanceState, morphFromInstance, patchFromInstance } from './engine/pluginEngineHost.ts';
import { bindVerticalDrag } from './engine/verticalDrag.ts';
import { blockDrops } from './engine/noDrops.ts';
import { bindKeyboardCapture } from './engine/pluginKeyboard.ts';
import { openPluginLibrary } from './library/plugin-storage.ts';
import { openPluginSettings } from './engine/pluginSettings.ts';
import { openPluginKeys } from './engine/pluginKeys.ts';
import { i18n } from './i18n/i18n.svelte.ts';

async function open(): Promise<void> {
  const bridge = webviewBridge();
  const host = new PluginEngineHost(bridge, loadInit().patch);
  bindVerticalDrag(window, '.dial input');
  // A file dropped on the window must not take the webview away from the app, and drops are not offered (docs/plugin-window.md, Images).
  blockDrops(window);
  // The computer keyboard stays with the Plugin host unless a text field has focus; the helper process binds the request.
  // Windows also binds `otomancerKeyboardRelease`: a click anywhere puts the webview's window in front, and the keys are the Plugin host's again.
  const helper = window as unknown as { otomancerKeyboard?: (typing: boolean) => unknown; otomancerKeyboardRelease?: () => unknown };
  const checkKeyboard = bindKeyboardCapture(
    window,
    () => document.activeElement as HTMLElement | null,
    (typing) => void helper.otomancerKeyboard?.(typing),
    undefined,
    () => void helper.otomancerKeyboardRelease?.(),
  );
  new MutationObserver(checkKeyboard).observe(document.body, { childList: true, subtree: true });
  // Letting go of a control ends the Plugin host's gesture (a knob turned with the arrow keys is let go on keyup).
  for (const type of ['pointerup', 'pointercancel', 'keyup', 'blur']) window.addEventListener(type, () => host.endGesture());
  const state = await fetchInstanceState(bridge);
  // The settings are one file for the machine, shared by every instance (docs/plugin-midi.md): read before the app starts, so it starts in the saved language.
  const settings = await openPluginSettings(bridge);
  i18n.followStorage(settings.storage);
  // The provider keys are the instance's: the OS keychain, or a file only the user can read (docs/privacy.md, Plugin). Never this page's storage.
  const keys = await openPluginKeys(bridge);
  const initial = patchFromInstance(state, loadInit().patch);
  host.adopt(initial); // the instance has it, with its own JSON
  // The Library is on disk, shared by every instance (ADR 0004); the favourite Factory Patches are read before the app starts.
  const library = await openPluginLibrary(bridge);
  mount(App, { target: document.getElementById('app')!, props: { host, plugin: { initial, library, settings, keys, interrupted: state.interrupted, undo: state.undo, morph: morphFromInstance(state) } } });
}
void open();
