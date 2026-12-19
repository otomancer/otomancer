<script lang="ts">
  import { laneRange } from '../state/pattern.ts';
  import type { Lane } from '../state/pattern.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';

  // One lane of the step editor (docs/ui.md, Pattern tab): a bar per step that is dragged, or moved with the arrow keys.
  let {
    steps,
    lane,
    laneLabel,
    current,
    onset,
    onend,
  }: {
    steps: readonly Record<string, number>[];
    lane: Lane;
    /** The lane's name in the UI language. */
    laneLabel: string;
    /** The step that played last, or -1. */
    current: number;
    onset: (step: number, value: number) => void;
    onend: () => void;
  } = $props();

  const range = $derived(laneRange(lane));
  const fraction = (v: number) => (v - range.min) / (range.max - range.min);
  const unit = $derived(lane === 'offset' ? ' st' : ' %');
  const show = (v: number) => `${fmt.number(v, { maximumFractionDigits: 0 })}${unit}`;

  function drag(e: PointerEvent, k: number) {
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const f = Math.min(1, Math.max(0, 1 - (e.clientY - rect.top) / rect.height));
    onset(k, range.min + f * (range.max - range.min));
  }
  function key(e: KeyboardEvent, k: number) {
    const dir = e.key === 'ArrowUp' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowDown' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    const step = range.int ? 1 : e.shiftKey ? 10 : 1;
    onset(k, steps[k]![lane]! + dir * step);
    onend();
  }
</script>

<div class="lane" data-testid="lane" data-lane={lane} role="group" aria-label={laneLabel}>
  {#each steps as step, k (k)}
    <div class="col" class:current={current === k} data-testid="step-{k}">
      <div
        class="bar"
        class:bipolar={lane === 'offset'}
        role="slider"
        tabindex="0"
        aria-orientation="vertical"
        aria-label={t(m.pattern_step_label, { n: k + 1, lane: laneLabel })}
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuenow={step[lane]}
        aria-valuetext={show(step[lane]!)}
        title={show(step[lane]!)}
        data-value={step[lane]}
        onpointerdown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag(e, k);
        }}
        onpointermove={(e) => {
          if (e.buttons & 1) drag(e, k);
        }}
        onpointerup={onend}
        onpointercancel={onend}
        onkeydown={(e) => key(e, k)}
      >
        <div class="fill" style:height="{fraction(step[lane]!) * 100}%"></div>
      </div>
      <span class="n">{k + 1}</span>
    </div>
  {/each}
</div>

<style>
  .lane {
    display: flex;
    gap: 3px;
    align-items: flex-end;
  }
  .col {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 2px;
  }
  .bar {
    position: relative;
    height: 5rem;
    background: #1d2029;
    border: 1px solid #2b2f3b;
    border-radius: 3px;
    display: flex;
    align-items: flex-end;
    cursor: ns-resize;
    touch-action: none;
  }
  .bar:focus-visible {
    outline: 2px solid #7fd1ae;
  }
  .bar.bipolar::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    border-top: 1px dashed #4a5064;
  }
  .fill {
    width: 100%;
    background: #4f8f7a;
    border-radius: 2px;
  }
  .current .fill {
    background: #7fd1ae;
  }
  .n {
    text-align: center;
    font-size: 0.7rem;
    color: #9aa1b2;
  }
  .current .n {
    color: #e6e8ee;
  }
</style>
