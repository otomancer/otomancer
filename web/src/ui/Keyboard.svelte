<script lang="ts">
  import type { EngineHost, EngineStatus } from '../engine/engineHost.ts';
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { velocityFromClick } from './velocity.ts';

  let { host, status }: { host: EngineHost; status: EngineStatus } = $props();
  const playable = $derived(status === 'ready');
  let refused = $state(false);

  // Held keys do not outlive the engine they were pressed on; a refusal message goes away with the cause.
  $effect(() => {
    if (playable) refused = false;
    else {
      held.clear();
      pressed = new Set();
    }
  });

  const FIRST_NOTE = 48; // C3
  const WHITE_KEYS = 22; // C3 .. B5, plus a closing C6
  const hasBlackAfter = [true, true, false, true, true, true, false]; // C C# D D# E | F F# G G# A A# B

  interface Cell {
    white: number;
    black: number | null;
  }

  const cells: Cell[] = [];
  const whiteOffsets = [0, 2, 4, 5, 7, 9, 11];
  for (let i = 0; i < WHITE_KEYS; i++) {
    const octave = Math.floor(i / 7);
    const step = i % 7;
    const white = FIRST_NOTE + octave * 12 + whiteOffsets[step]!;
    cells.push({ white, black: hasBlackAfter[step] && i < WHITE_KEYS - 1 ? white + 1 : null });
  }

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
    host.noteOn(note, velocityFromClick(event.clientY - rect.top, rect.height));
  }

  function release(event: PointerEvent) {
    const note = held.get(event.pointerId);
    if (note === undefined) return;
    held.delete(event.pointerId);
    const next = new Set(pressed);
    next.delete(note);
    pressed = next;
    host.noteOff(note);
  }
</script>

<div class="instrument">
<div class="keyboard" role="group" aria-label={t(m.keyboard_label)}>
  {#each cells as cell (cell.white)}
    <div class="cell">
      <button
        type="button"
        class="white"
        class:down={pressed.has(cell.white)}
        data-note={cell.white}
        aria-label={t(m.key_label, { note: cell.white })}
        onpointerdown={(e) => press(e, cell.white)}
        onpointerup={release}
        onpointercancel={release}
        onlostpointercapture={release}
      ></button>
      {#if cell.black !== null}
        <button
          type="button"
          class="black"
          class:down={pressed.has(cell.black)}
          data-note={cell.black}
          aria-label={t(m.key_label, { note: cell.black })}
          onpointerdown={(e) => press(e, cell.black!)}
          onpointerup={release}
          onpointercancel={release}
          onlostpointercapture={release}
        ></button>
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
  {#if refused && !playable}
    <p class="refusal" role="alert" data-testid="notes-refused">
      {status === 'failed' ? t(m.notes_refused_stopped) : t(m.notes_refused_loading)}
    </p>
  {/if}
</div>

<style>
  .instrument {
    position: relative;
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
    margin: 0.25rem 0 0;
    color: #ffcf8d;
    font-size: 0.9rem;
  }
  .keyboard {
    display: flex;
    height: 11rem;
    user-select: none;
    touch-action: none;
  }
  .cell {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
  }
  button {
    border: 1px solid #0b0c10;
    padding: 0;
    cursor: pointer;
  }
  .white {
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
