<script lang="ts">
  import type { PatchJson } from '@otomancer/schema';
  import type { EngineHost, EngineSnapshot } from '../engine/engineHost.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import {
    CHORD_MAX,
    LANES,
    PATTERN_DIVISIONS,
    PATTERN_MODES,
    PATTERN_ORDERS,
    STEP_MAX,
    TEMPO_MAX,
    TEMPO_MIN,
  } from '../state/pattern.ts';
  import type { Lane } from '../state/pattern.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import LaneEditor from './LaneEditor.svelte';

  // The Pattern tab (docs/ui.md): transport, tempo, every Pattern field and the lane step editor.
  let {
    host,
    store,
    patch,
    tempo,
    tempoLock,
    tempoLockable = true,
    latch,
    snapshot,
    readOnly = false,
    strip = false,
  }: {
    /** Perform mode's strip: mode, transport, tempo, division, swing and the steps; no root, order, octaves or chord. */
    strip?: boolean;
    host: EngineHost;
    store: PatchStore;
    patch: PatchJson;
    /** The tempo in force (the locked one while the lock is on). */
    tempo: number;
    tempoLock: boolean;
    /** False in the Plugin's window, where the Plugin host's tempo always wins. */
    tempoLockable?: boolean;
    latch: boolean;
    snapshot: EngineSnapshot;
    /** Morph is engaged: the Pattern is shown but cannot be edited. */
    readOnly?: boolean;
  } = $props();

  let lane = $state<Lane>('velocity');
  const pattern = $derived(patch.pattern);
  const off = $derived(pattern.mode === 'off');
  const laneLabels: Record<Lane, () => string> = {
    velocity: () => t(m.pattern_lane_velocity),
    gate: () => t(m.pattern_lane_gate),
    probability: () => t(m.pattern_lane_probability),
    offset: () => t(m.pattern_lane_offset),
  };
  const modeLabels: Record<string, () => string> = {
    off: () => t(m.pattern_mode_off),
    arp: () => t(m.pattern_mode_arp),
    sequence: () => t(m.pattern_mode_sequence),
    drone: () => t(m.pattern_mode_drone),
  };
  /** A discrete control ends its own gesture at once. */
  const discrete = (change: () => void) => {
    change();
    store.endGesture();
  };
</script>

<section class="pattern" class:strip data-testid="pattern-tab">
  <div class="row transport">
    <button
      type="button"
      data-testid="pattern-play"
      aria-pressed={snapshot.pattern.playing}
      disabled={off}
      onclick={() => {
        void host.resume();
        host.transport(!snapshot.pattern.playing);
      }}>{snapshot.pattern.playing ? t(m.pattern_stop) : t(m.pattern_play)}</button
    >
    <button type="button" data-testid="pattern-latch" aria-pressed={latch} onclick={() => store.setLatch(!latch)}>{t(m.pattern_latch)}</button>
    <label class="tempo">
      {t(m.pattern_tempo)}
      <input
        type="range"
        data-testid="pattern-tempo"
        min={TEMPO_MIN}
        max={TEMPO_MAX}
        step="1"
        value={tempo}
        disabled={readOnly}
        oninput={(e) => store.setTempo(e.currentTarget.valueAsNumber)}
        onchange={() => store.endGesture()}
      />
      <output data-testid="pattern-tempo-value">{t(m.pattern_tempo_value, { bpm: fmt.number(tempo, { maximumFractionDigits: 0 }) })}</output>
    </label>
    {#if tempoLockable}
    <label class="lock">
      <input type="checkbox" data-testid="pattern-tempo-lock" checked={tempoLock} onchange={(e) => store.setTempoLock(e.currentTarget.checked)} />
      {t(m.pattern_tempo_lock)}
    </label>
    {/if}
  </div>

  <fieldset class="frame" disabled={readOnly}>
  <div class="grid">
    <label>
      {t(m.pattern_mode)}
      <select data-testid="pattern-mode" value={pattern.mode} onchange={(e) => discrete(() => store.setPatternField('mode', e.currentTarget.value))}>
        {#each PATTERN_MODES as mode (mode)}
          <option value={mode}>{modeLabels[mode]!()}</option>
        {/each}
      </select>
    </label>
    {#if !strip}
      <label>
        {t(m.pattern_root)}
        <input
          type="number"
          data-testid="pattern-root"
          min="24"
          max="96"
          step="1"
          value={pattern.root}
          onchange={(e) => discrete(() => store.setPatternField('root', e.currentTarget.valueAsNumber))}
        />
      </label>
      <label>
        {t(m.pattern_order)}
        <select data-testid="pattern-order" value={pattern.order} onchange={(e) => discrete(() => store.setPatternField('order', e.currentTarget.value))}>
          {#each PATTERN_ORDERS as order (order)}
            <option value={order}>{order}</option>
          {/each}
        </select>
      </label>
      <label>
        {t(m.pattern_octaves)}
        <input
          type="number"
          data-testid="pattern-octaves"
          min="1"
          max="4"
          step="1"
          value={pattern.octaves}
          onchange={(e) => discrete(() => store.setPatternField('octaves', e.currentTarget.valueAsNumber))}
        />
      </label>
    {/if}
    <label>
      {t(m.pattern_division)}
      <select data-testid="pattern-division" value={pattern.division} onchange={(e) => discrete(() => store.setPatternField('division', e.currentTarget.value))}>
        {#each PATTERN_DIVISIONS as division (division)}
          <option value={division}>{division}</option>
        {/each}
      </select>
    </label>
    <label>
      {t(m.pattern_swing)}
      <input
        type="range"
        data-testid="pattern-swing"
        min="0"
        max="100"
        step="1"
        value={pattern.swing}
        oninput={(e) => store.setPatternField('swing', e.currentTarget.valueAsNumber)}
        onchange={() => store.endGesture()}
      />
    </label>
  </div>

  {#if !strip}
    <fieldset class="chord" data-testid="pattern-chord">
      <legend>{t(m.pattern_chord)}</legend>
      {#each pattern.chord as interval, i (i)}
        <span class="interval">
          <input
            type="number"
            min="0"
            max="24"
            step="1"
            aria-label={t(m.pattern_chord_interval, { n: i + 1 })}
            data-testid="pattern-chord-{i}"
            value={interval}
            onchange={(e) => {
              discrete(() => store.setChordInterval(i, e.currentTarget.valueAsNumber));
              e.currentTarget.value = String(store.state.patch.pattern.chord[i]); // a refused duplicate springs back
            }}
          />
          <button
            type="button"
            aria-label={t(m.pattern_chord_remove, { n: i + 1 })}
            disabled={pattern.chord.length <= 1}
            onclick={() => discrete(() => store.removeChordInterval(i))}>−</button
          >
        </span>
      {/each}
      <button type="button" data-testid="pattern-chord-add" disabled={pattern.chord.length >= CHORD_MAX} onclick={() => discrete(() => store.addChordInterval())}>{t(m.pattern_chord_add)}</button>
      <span class="count">{t(m.pattern_chord_count, { count: pattern.chord.length, max: CHORD_MAX })}</span>
    </fieldset>
  {/if}
  <div class="steps" data-testid="pattern-steps">
    <div class="row">
      <span class="lanes" role="group" aria-label={t(m.pattern_lane)}>
        {#each LANES as l (l)}
          <button type="button" data-testid="pattern-lane-{l}" aria-pressed={lane === l} onclick={() => (lane = l)}>{laneLabels[l]()}</button>
        {/each}
      </span>
      <span class="stepcount">
        <button
          type="button"
          data-testid="pattern-steps-minus"
          aria-label={t(m.pattern_steps_fewer)}
          disabled={pattern.steps.length <= 1}
          onclick={() => discrete(() => store.setStepCount(pattern.steps.length - 1))}>−</button
        >
        <output data-testid="pattern-steps-count">{t(m.pattern_steps_count, { count: pattern.steps.length, max: STEP_MAX })}</output>
        <button
          type="button"
          data-testid="pattern-steps-plus"
          aria-label={t(m.pattern_steps_more)}
          disabled={pattern.steps.length >= STEP_MAX}
          onclick={() => discrete(() => store.setStepCount(pattern.steps.length + 1))}>+</button
        >
      </span>
    </div>
    <LaneEditor
      steps={pattern.steps}
      {lane}
      laneLabel={laneLabels[lane]()}
      current={snapshot.pattern.running ? snapshot.pattern.step : -1}
      onset={(k, v) => store.setStepValue(k, lane, v)}
      onend={() => store.endGesture()}
    />
    {#if off}<p class="hint">{t(m.pattern_off_hint)}</p>{/if}
  </div>
  </fieldset>
</section>

<style>
  .frame {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .strip .frame {
    align-items: stretch;
    flex-wrap: nowrap;
  }
  .pattern {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem;
    align-items: center;
    justify-content: space-between;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
    gap: 0.5rem;
  }
  label {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    font-size: 0.85rem;
    min-width: 0;
  }
  .tempo,
  .lock {
    flex-direction: row;
    align-items: center;
    gap: 0.4rem;
  }
  button,
  select,
  input[type='number'] {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.2rem 0.5rem;
    min-width: 0;
  }
  button[aria-pressed='true'] {
    border-color: #7fd1ae;
    color: #7fd1ae;
  }
  button:disabled {
    opacity: 0.4;
  }
  fieldset {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    align-items: center;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    min-width: 0;
  }
  legend {
    font-size: 0.85rem;
  }
  .interval {
    display: inline-flex;
    gap: 0.2rem;
  }
  .interval input {
    width: 3.2rem;
  }
  .count,
  .hint {
    color: #9aa1b2;
    font-size: 0.8rem;
  }
  .steps {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
  }
  .lanes,
  .stepcount {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
  }
</style>
