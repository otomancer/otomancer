<script lang="ts">
  import { realToNormalized, normalizedToReal } from '@otomancer/schema';
  import type { uiParams } from '@otomancer/schema/generated/ui-metadata.ts';
  import type { ParamValue } from '../state/params.ts';

  type UiParam = (typeof uiParams)[number];

  // The control is generated from the parameter's UI metadata: a slider for numbers (on the parameter's own curve),
  // a select for enums, a checkbox for booleans. `onedit` applies a value now; `onend` ends the gesture.
  let {
    param,
    value,
    onedit,
    onend,
    armed = false,
    disabled = false,
  }: {
    param: UiParam;
    value: ParamValue;
    onedit: (value: ParamValue) => void;
    onend: () => void;
    /** A Macro is armed: a movement is an offset, not a new base, so the control springs back to the base value. */
    armed?: boolean;
    /** Read-only (Morph engaged): the control only shows the value. */
    disabled?: boolean;
  } = $props();

  const STEPS = 1000;
</script>

{#if param.type === 'enum'}
  <select
    aria-label={param.id}
    {disabled}
    value={value as string}
    onchange={(e) => {
      onedit(e.currentTarget.value);
      onend();
      if (armed) e.currentTarget.value = value as string;
    }}
  >
    {#each param.values as option (option)}
      <option value={option}>{option}</option>
    {/each}
  </select>
{:else if param.type === 'bool'}
  <input
    type="checkbox"
    aria-label={param.id}
    {disabled}
    checked={value as boolean}
    onchange={(e) => {
      onedit(e.currentTarget.checked);
      onend();
      if (armed) e.currentTarget.checked = value as boolean;
    }}
  />
{:else if param.type === 'int'}
  <input
    type="range"
    aria-label={param.id}
    {disabled}
    min={param.min}
    max={param.max}
    step="1"
    value={value as number}
    oninput={(e) => onedit(e.currentTarget.valueAsNumber)}
    onchange={(e) => {
      onend();
      if (armed) e.currentTarget.value = String(value);
    }}
  />
{:else}
  <input
    type="range"
    aria-label={param.id}
    {disabled}
    min="0"
    max={STEPS}
    step="1"
    value={Math.round(realToNormalized(param, value as number) * STEPS)}
    oninput={(e) => onedit(normalizedToReal(param, e.currentTarget.valueAsNumber / STEPS))}
    onchange={(e) => {
      onend();
      if (armed) e.currentTarget.value = String(Math.round(realToNormalized(param, value as number) * STEPS));
    }}
  />
{/if}

<style>
  input[type='range'] {
    width: 100%;
    min-width: 5rem;
  }
  select {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.1rem 0.3rem;
    max-width: 100%;
  }
</style>
