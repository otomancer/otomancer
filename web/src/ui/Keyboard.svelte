<script lang="ts">
  import type { EngineHost, EngineStatus } from '../engine/engineHost.ts';
  import type { KeysTo } from '../state/keyboardController.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import type { HoldState } from '../state/holdState.ts';
  import type { KeyboardInput, KeyboardInputState } from '../state/keyboardInput.ts';
  import { keyLabel } from '../state/keyLabels.ts';
  import type { LayoutMapLike } from '../state/keyLabels.ts';
  import { MAX_OCTAVE, MIN_OCTAVE, codesForNote } from '../state/keyMap.ts';
  import KeyMap from './KeyMap.svelte';
  import { velocityFromClick } from './velocity.ts';

  let {
    host,
    status,
    hold,
    input,
    inputState,
    layout,
    refusedByKeys,
    onpanic,
    octaves = 2,
    midiAvailable = false,
    midiEnabled = false,
    onenablemidi = () => {},
    modWheel = null,
    keysTo = null,
    computerKeys = true,
  }: {
    /** False in the Plugin, where the computer keyboard plays no notes: no key labels, no key map. */
    computerKeys?: boolean;
    /** Where the computer keys go, shown here too in Perform mode. */
    keysTo?: KeysTo | null;
    /** Perform mode's mod wheel, beside a larger keyboard; null without one. */
    modWheel?: { readonly value: number; onchange: (value: number) => void } | null;
    host: EngineHost;
    status: EngineStatus;
    hold: HoldState;
    input: KeyboardInput;
    inputState: KeyboardInputState;
    layout: LayoutMapLike | null;
    /** A computer-keyboard note was refused because the engine cannot play. */
    refusedByKeys: boolean;
    onpanic: () => void;
    /** 2 in Generate mode, 3 in Perform mode (docs/input.md, On-screen keyboard). */
    octaves?: number;
    /** WebMIDI exists; the Enable MIDI button shows until MIDI is on. */
    midiAvailable?: boolean;
    midiEnabled?: boolean;
    onenablemidi?: () => void;
  } = $props();
  const playable = $derived(status === 'ready');
  let refused = $state(false);
  let keyMapOpen = $state(false);

  // Held keys do not outlive the engine they were pressed on; a refusal message goes away with the cause.
  $effect(() => {
    if (playable) refused = false;
    else {
      held.clear();
      pressed = new Set();
      hold.reset();
    }
  });

  const hasBlackAfter = [true, true, false, true, true, true, false]; // C C# D D# E | F F# G G# A A# B
  const whiteOffsets = [0, 2, 4, 5, 7, 9, 11];

  interface Cell {
    white: number;
    black: number | null;
  }

  // The range starts at the shared octave offset: C3 at offset 0, and a closing C. Notes above G9 do not exist.
  const cells = $derived.by(() => {
    const first = 48 + 12 * inputState.octave;
    const whiteKeys = 7 * octaves + 1;
    const out: Cell[] = [];
    for (let i = 0; i < whiteKeys; i++) {
      const white = first + Math.floor(i / 7) * 12 + whiteOffsets[i % 7]!;
      if (white > 127) break;
      const black = hasBlackAfter[i % 7] && i < whiteKeys - 1 && white + 1 <= 127 ? white + 1 : null;
      out.push({ white, black });
    }
    return out;
  });

  /** The computer keys that play `note` at the current offset, as labelled on this keyboard. */
  const keysFor = (note: number) => codesForNote(note, inputState.octave).map((code) => keyLabel(code, layout));
  const keyHint = (note: number) => {
    const keys = computerKeys ? keysFor(note) : [];
    return keys.length === 0 ? t(m.key_label, { note }) : t(m.key_label_with_keys, { note, keys: keys.join(' / ') });
  };

  let pressed = $state(new Set<number>());
  const held = new Map<number, number>(); // pointerId -> note

  function refuse() {
    // Still a gesture: it lets the audio run once the engine is up.
    void host.resume();
    refused = true;
  }

  function press(event: PointerEvent, note: number) {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.stopPropagation();
    if (!playable) return refuse();
    const key = event.currentTarget as HTMLElement;
    const rect = key.getBoundingClientRect();
    key.setPointerCapture(event.pointerId);
    held.set(event.pointerId, note);
    pressed = new Set(pressed).add(note);
    void host.resume();
    const id = event.pointerId;
    hold.keyDown(`pointer:${id}`, note, velocityFromClick(event.clientY - rect.top, rect.height));
    // A mode switch takes this keyboard away while the key is down: its own pointerup never comes, the window's does.
    const lifted = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      window.removeEventListener('pointerup', lifted);
      window.removeEventListener('pointercancel', lifted);
      hold.keyUp(`pointer:${id}`);
    };
    window.addEventListener('pointerup', lifted);
    window.addEventListener('pointercancel', lifted);
  }

  function release(event: PointerEvent) {
    const note = held.get(event.pointerId);
    if (note === undefined) return;
    held.delete(event.pointerId);
    const next = new Set(pressed);
    next.delete(note);
    pressed = next;
    hold.keyUp(`pointer:${event.pointerId}`);
  }
</script>

<div class="toolbar" role="group" aria-label={t(m.keyboard_label)}>
  <button type="button" data-testid="octave-down" disabled={inputState.octave <= MIN_OCTAVE} onclick={() => input.shiftOctave(-1)}>{t(m.kbd_octave_down)}</button>
  <span class="octave" data-testid="octave-value">{t(m.kbd_octave_value, { offset: inputState.octave })}</span>
  <button type="button" data-testid="octave-up" disabled={inputState.octave >= MAX_OCTAVE} onclick={() => input.shiftOctave(1)}>{t(m.kbd_octave_up)}</button>
  <label class="vel">
    {t(m.kbd_velocity)}
    <input
      type="range"
      data-testid="velocity"
      min="1"
      max="127"
      value={inputState.velocity}
      oninput={(e) => input.setVelocity(Number(e.currentTarget.value))}
    />
    <output>{inputState.velocity}</output>
  </label>
  {#if computerKeys}
  <label class="labels">
    <input type="checkbox" data-testid="key-labels" checked={inputState.keyLabels} onchange={(e) => input.setKeyLabels(e.currentTarget.checked)} />
    {t(m.kbd_labels)}
  </label>
  {/if}
  <span class="spacer"></span>
  {#if keysTo}
    <span class="focus" data-testid="keyboard-focus" data-keys={keysTo} title={t(m.keys_indicator_label)}>{keysTo === 'notes' ? t(m.keys_to_notes) : t(m.keys_to_typing)}</span>
  {/if}
  {#if midiAvailable && !midiEnabled}
    <button type="button" data-testid="midi-enable" title={t(m.midi_enable_title)} onclick={onenablemidi}>{t(m.midi_enable)}</button>
  {/if}
  <button type="button" data-testid="panic" title={computerKeys ? t(m.kbd_panic_title) : t(m.kbd_panic)} onclick={onpanic}>{t(m.kbd_panic)}</button>
  {#if computerKeys}
  <button type="button" data-testid="keymap-open" title={t(m.kbd_keymap_title)} aria-label={t(m.kbd_keymap_title)} onclick={() => (keyMapOpen = true)}>{t(m.kbd_keymap)}</button>
  {/if}
</div>
{#if keyMapOpen}
  <KeyMap {layout} octave={inputState.octave} onclose={() => (keyMapOpen = false)} />
{/if}

<div class="instrument" class:large={modWheel !== null}>
{#if modWheel}
  <label class="wheel">
    <input
      type="range"
      data-testid="mod-wheel"
      min="0"
      max="1"
      step="0.001"
      value={modWheel.value}
      oninput={(e) => modWheel.onchange(e.currentTarget.valueAsNumber)}
    />
    {t(m.kbd_mod_wheel)}
  </label>
{/if}
<div class="keyboard" data-testid="keyboard" role="group" aria-label={t(m.keyboard_label)}>
  {#each cells as cell (cell.white)}
    <div class="cell">
      <button
        type="button"
        class="white"
        class:down={pressed.has(cell.white)}
        data-note={cell.white}
        aria-label={keyHint(cell.white)}
        title={keyHint(cell.white)}
        onpointerdown={(e) => press(e, cell.white)}
        onpointerup={release}
        onpointercancel={release}
        onlostpointercapture={release}
      >{#if computerKeys && inputState.keyLabels}<span class="cap" data-testid="key-cap">{keysFor(cell.white)[0] ?? ''}</span>{/if}</button>
      {#if cell.black !== null}
        <button
          type="button"
          class="black"
          class:down={pressed.has(cell.black)}
          data-note={cell.black}
          aria-label={keyHint(cell.black)}
          title={keyHint(cell.black)}
          onpointerdown={(e) => press(e, cell.black!)}
          onpointerup={release}
          onpointercancel={release}
          onlostpointercapture={release}
        >{#if computerKeys && inputState.keyLabels}<span class="cap" data-testid="key-cap">{keysFor(cell.black)[0] ?? ''}</span>{/if}</button>
      {/if}
    </div>
  {/each}
</div>
  {#if status === 'idle' || status === 'loading'}
    <!-- The engine is generating its wavetables: the instrument area is covered, the rest of the UI works. -->
    <div class="overlay" role="status" data-testid="engine-loading-overlay" onpointerdown={refuse}>
      {t(m.engine_overlay_loading)}
    </div>
  {/if}
  {#if (refused || refusedByKeys) && !playable}
    <p class="refusal" role="alert" data-testid="notes-refused">
      {status === 'failed' ? t(m.notes_refused_stopped) : t(m.notes_refused_loading)}
    </p>
  {/if}
</div>

<style>
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
    margin-bottom: 0.4rem;
    font-size: 0.85rem;
  }
  .toolbar button {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.6rem;
    cursor: pointer;
  }
  .toolbar button:disabled {
    opacity: 0.4;
  }
  .vel {
    display: flex;
    gap: 0.3rem;
    align-items: center;
  }
  .spacer {
    flex: 1;
  }
  .focus {
    color: #7fd1ae;
  }
  .focus[data-keys='typing'] {
    color: #e6b54f;
  }
  .cap {
    display: block;
    position: absolute;
    bottom: 0.25rem;
    left: 0;
    right: 0;
    font-size: 0.7rem;
    pointer-events: none;
  }
  .white .cap {
    color: #4a4f5e;
  }
  .black .cap {
    color: #aab;
    bottom: 0.15rem;
  }
  .instrument {
    position: relative;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }
  .wheel {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.2rem;
    font-size: 0.75rem;
    max-width: 4rem;
    text-align: center;
  }
  .wheel input {
    writing-mode: vertical-lr;
    direction: rtl;
    flex: 1;
    min-height: 0;
    width: 2rem;
  }
  .large .keyboard,
  .large .wheel {
    height: 14rem;
  }
  .overlay {
    position: absolute;
    inset: 0;
    z-index: 2;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(20, 22, 28, 0.85);
    color: #e6e8ee;
    text-align: center;
    padding: 1rem;
  }
  .refusal {
    flex-basis: 100%;
    margin: 0.25rem 0 0;
    color: #ffcf8d;
    font-size: 0.9rem;
  }
  .keyboard {
    display: flex;
    flex: 1 1 0;
    min-width: 0;
    height: 11rem;
    user-select: none;
    touch-action: none;
  }
  .cell {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
  }
  .keyboard button {
    border: 1px solid #0b0c10;
    padding: 0;
    cursor: pointer;
  }
  .white {
    position: relative;
    display: block;
    width: 100%;
    height: 100%;
    background: #f1f2f6;
    border-radius: 0 0 4px 4px;
  }
  .white.down {
    background: #7fd1ae;
  }
  .black {
    position: absolute;
    top: 0;
    right: -0.9rem;
    z-index: 1;
    width: 1.8rem;
    height: 62%;
    background: #1b1d24;
    border-radius: 0 0 3px 3px;
  }
  .black.down {
    background: #3f8f73;
  }
</style>
