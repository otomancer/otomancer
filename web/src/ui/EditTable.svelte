<script lang="ts">
  import { definition } from '@llm-synth/schema';
  import { uiGroups, uiParams } from '@llm-synth/schema/generated/ui-metadata.ts';
  import type { PatchJson } from '@llm-synth/schema';
  import type { EngineSnapshot } from '../engine/engineHost.ts';
  import { effectiveDiffers, fromEngineValue, paramValue } from '../state/params.ts';
  import type { ParamValue } from '../state/params.ts';
  import { filterParams, macrosTargeting } from '../state/paramTable.ts';
  import type { PatchStore } from '../state/patchStore.ts';
  import type { MacroRefusal } from '../state/macros.ts';
  import * as m from '../paraglide/messages.js';
  import { fmt, t } from '../i18n/i18n.svelte.ts';
  import { groupMessage, paramMessage } from '../i18n/schemaText.ts';
  import { MACRO_COLOURS } from './macroColours.ts';
  import ParamControl from './ParamControl.svelte';

  let {
    store,
    patch,
    snapshot,
    armed = null,
    onrefuse = () => {},
    readOnly = false,
  }: {
    store: PatchStore;
    patch: PatchJson;
    snapshot: EngineSnapshot;
    /** The armed Macro: moving a float parameter then sets that Macro's offset instead of the base. */
    armed?: number | null;
    /** A movement while armed was refused (a non-float parameter, a full Macro). */
    onrefuse?: (reason: MacroRefusal, param: string) => void;
    /** Morph is engaged: the rows show the blended (effective) values and cannot be edited. */
    readOnly?: boolean;
  } = $props();

  function edit(id: string, value: ParamValue) {
    if (armed === null) {
      store.setParam(id, value);
      return;
    }
    const outcome = store.assignMacroOffset(armed, id, value);
    if (outcome !== 'ok' && outcome !== 'locked') onrefuse(outcome, id);
  }

  const specs = new Map(definition.params.map((p) => [p.id, p]));
  let query = $state('');
  let group = $state('');
  let changedOnly = $state(false);

  const rows = $derived(filterParams({ params: uiParams, patch, definition, query, group: group || null, changedOnly, extraText: (id) => t(paramMessage(id)) }));

  const number = (v: number) => fmt.number(v, { maximumFractionDigits: 3 });
  /** A value as the user reads it: numbers in the UI language with their unit, enums and booleans as they are. */
  function show(param: (typeof uiParams)[number], value: ParamValue): string {
    if (typeof value === 'number') return param.type === 'enum' || param.type === 'bool' ? String(value) : `${number(value)}${'unit' in param && param.unit ? ` ${param.unit}` : ''}`;
    return String(value);
  }
</script>

<section class="edit" data-testid="edit-table">
  <div class="filters">
    <input
      type="search"
      data-testid="edit-search"
      placeholder={t(m.edit_search)}
      aria-label={t(m.edit_search)}
      bind:value={query}
    />
    <select data-testid="edit-group" aria-label={t(m.edit_group_label)} bind:value={group}>
      <option value="">{t(m.edit_group_all)}</option>
      {#each uiGroups as g (g.id)}
        <option value={g.id}>{t(groupMessage(g.id))}</option>
      {/each}
    </select>
    <label class="changed"><input type="checkbox" data-testid="edit-changed-only" bind:checked={changedOnly} /> {t(m.edit_changed_only)}</label>
    <span class="count" data-testid="edit-count">{t(m.edit_count, { shown: rows.length, total: uiParams.length })}</span>
  </div>

  <div class="rows" role="table">
    {#each rows as param (param.id)}
      {@const spec = specs.get(param.id)!}
      {@const effective = snapshot.effective[param.num]}
      {@const value = readOnly && effective !== undefined ? fromEngineValue(spec, effective) : paramValue(patch, param.id)}
      {@const differs = !readOnly && effectiveDiffers(spec, value, effective)}
      <div class="row" role="row" data-param={param.id}>
        <div class="name" role="cell">
          <code>{param.id}</code>
          {#each macrosTargeting(patch, param.id) as macro (macro)}
            <span
              class="dot"
              data-testid="dot-{param.id}-{macro}"
              style:background={MACRO_COLOURS[macro]}
              title={t(m.edit_macro_dot, { n: macro + 1, name: patch.macros[macro]!.name || t(m.macro_default_name, { n: macro + 1 }) })}
            ></span>
          {/each}
          <span class="meaning">{t(paramMessage(param.id))}</span>
        </div>
        <div
          class="control"
          class:armed={armed !== null && spec.type === 'float'}
          style:--colour={armed === null ? undefined : MACRO_COLOURS[armed]}
          role="cell"
        >
          <ParamControl
            {param}
            {value}
            armed={armed !== null}
            disabled={readOnly}
            onedit={(v) => edit(param.id, v)}
            onend={() => store.endGesture()}
          />
        </div>
        <div class="value" role="cell">
          <span data-testid="value-{param.id}">{show(param, value)}</span>
          {#if differs}
            <span class="effective" title={t(m.edit_effective_title)} data-testid="effective-{param.id}">
              {t(m.edit_effective, { value: show(param, fromEngineValue(spec, effective!)) })}
            </span>
          {/if}
        </div>
      </div>
    {:else}
      <p class="empty">{t(m.edit_empty)}</p>
    {/each}
  </div>
</section>

<style>
  .edit {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-height: 0;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
    align-items: center;
  }
  .filters input[type='search'],
  .filters select {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.4rem;
    min-width: 0;
  }
  .filters input[type='search'] {
    flex: 1 1 10rem;
  }
  .changed {
    display: inline-flex;
    gap: 0.3rem;
    align-items: center;
    font-size: 0.9rem;
  }
  .count {
    color: #9aa1b2;
    font-size: 0.85rem;
  }
  .rows {
    overflow-y: auto;
    max-height: 20rem;
    border-top: 1px solid #2b2f3b;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 2fr) minmax(0, 1.2fr) minmax(0, 1fr);
    gap: 0.75rem;
    align-items: center;
    padding: 0.35rem 0.25rem;
    border-bottom: 1px solid #20232d;
  }
  .name {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  code {
    font-size: 0.9rem;
  }
  .meaning {
    color: #9aa1b2;
    font-size: 0.78rem;
    overflow-wrap: anywhere;
  }
  .dot {
    display: inline-block;
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    margin-left: 0.3rem;
  }
  .control.armed {
    outline: 2px solid var(--colour);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .value {
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
    font-size: 0.9rem;
  }
  .effective {
    color: #e6b54f;
    font-size: 0.8rem;
  }
  .empty {
    color: #9aa1b2;
    padding: 1rem 0.25rem;
  }
</style>
