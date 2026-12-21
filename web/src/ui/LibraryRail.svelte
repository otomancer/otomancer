<script lang="ts">
  import * as m from '../paraglide/messages.js';
  import { t } from '../i18n/i18n.svelte.ts';
  import { FILTERS } from '../library/browse.ts';
  import type { Filter } from '../library/browse.ts';
  import type { RailItem } from '../library/entry.ts';
  import { coverOf } from '../state/cover.ts';
  import Cover from './Cover.svelte';

  let {
    items,
    filter,
    query,
    currentId,
    onfilter,
    onquery,
    onnew,
    onload,
    onrename,
    onfavourite,
    ondelete,
    onclearhistory,
    onimport,
    onexport,
    onopenlink,
    morphEngaged = false,
    onuseb = () => {},
    onshare = () => {},
    shareable = true,
  }: {
    /** The visible rows, already filtered, searched and ordered. */
    items: readonly RailItem[];
    filter: Filter;
    query: string;
    currentId: string | null;
    onfilter: (filter: Filter) => void;
    onquery: (query: string) => void;
    onnew: () => void;
    onload: (id: string) => void;
    onrename: (id: string, name: string) => void;
    onfavourite: (id: string, favourite: boolean) => void;
    ondelete: (id: string) => void;
    onclearhistory: () => void;
    onimport: (files: File[]) => void;
    onexport: () => void;
    /** Only in the Plugin's window, which has no address bar: a pasted share link is opened. */
    onopenlink?: (text: string) => void;
    /** Morph is engaged: each row offers "use as Morph B". */
    morphEngaged?: boolean;
    onuseb?: (id: string) => void;
    onshare?: (id: string) => void;
    /** False in the Plugin's window: no Share button on the rows. */
    shareable?: boolean;
  } = $props();

  let fileInput: HTMLInputElement;
  let link = $state('');

  const filterLabels = {
    all: m.filter_all,
    history: m.filter_history,
    favourites: m.filter_favourites,
    factory: m.filter_factory,
    captured: m.filter_captured,
    imported: m.filter_imported,
    saved: m.filter_saved,
  };
  const originLabels = {
    variation: m.origin_variation,
    capture: m.origin_capture,
    factory: m.origin_factory,
    imported: m.origin_imported,
    saved: m.origin_saved,
  };

  // Rename in place: Enter or leaving the field keeps the name, Esc cancels.
  let renaming = $state<string | null>(null);
  let draft = $state('');
  const startRename = (item: RailItem) => {
    if (item.factory) return;
    renaming = item.id;
    draft = item.name;
  };
  const commit = (id: string) => {
    if (renaming !== id) return;
    renaming = null;
    onrename(id, draft);
  };
  const focusOnMount = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };
  const clearHistory = () => {
    if (window.confirm(t(m.rail_clear_history_confirm))) onclearhistory();
  };
</script>

<aside class="rail" data-testid="library-rail">
  <h2>{t(m.rail_title)}</h2>
  <button type="button" class="new" data-testid="rail-new" onclick={onnew}>{t(m.rail_new_sound)}</button>
  <input
    type="search"
    data-testid="rail-search"
    aria-label={t(m.rail_search)}
    placeholder={t(m.rail_search_placeholder)}
    value={query}
    oninput={(e) => onquery(e.currentTarget.value)}
  />
  <div class="filters" role="group" aria-label={t(m.rail_filters)}>
    {#each FILTERS as f (f)}
      <button type="button" data-testid={`rail-filter-${f}`} aria-pressed={filter === f} onclick={() => onfilter(f)}>{t(filterLabels[f])}</button>
    {/each}
  </div>
  {#if items.length === 0}
    <p class="empty">{t(m.rail_empty)}</p>
  {:else}
    <ul data-testid="rail-list">
      {#each items as item (item.id)}
        <li class:current={item.id === currentId} data-testid="rail-row" data-id={item.id} data-origin={item.origin}>
          <button
            type="button"
            class="star"
            data-testid="rail-favourite"
            aria-pressed={item.favourite}
            aria-label={item.favourite ? t(m.rail_unfavourite) : t(m.rail_favourite)}
            onclick={() => onfavourite(item.id, !item.favourite)}>{item.favourite ? '★' : '☆'}</button
          >
          {#if renaming === item.id}
            <input
              type="text"
              class="rename"
              data-testid="rail-rename-input"
              aria-label={t(m.rail_rename_label, { name: item.name })}
              bind:value={draft}
              use:focusOnMount
              onblur={() => commit(item.id)}
              onkeydown={(e) => {
                if (e.key === 'Enter') commit(item.id);
                else if (e.key === 'Escape') {
                  e.stopPropagation();
                  renaming = null;
                }
              }}
            />
          {:else}
            <button type="button" class="load" data-testid="rail-load" aria-label={t(m.rail_load, { name: item.name })} ondblclick={() => startRename(item)} onclick={() => onload(item.id)}>
              <span class="thumb"><Cover cover={coverOf(item.patch)} /></span>
              <span class="label">
                <span class="name">{item.name}</span>
                <span class="origin">{t(originLabels[item.origin])}</span>
              </span>
            </button>
            {#if morphEngaged}
              <button type="button" class="small" data-testid="rail-use-b" aria-label={t(m.morph_use_b_label, { name: item.name })} onclick={() => onuseb(item.id)}>{t(m.morph_use_b)}</button>
            {/if}
            {#if shareable}
            <button type="button" class="small" data-testid="rail-share" aria-label={t(m.rail_share_label, { name: item.name })} onclick={() => onshare(item.id)}>{t(m.rail_share)}</button>
            {/if}
            {#if !item.factory}
              <button type="button" class="small" data-testid="rail-rename" onclick={() => startRename(item)}>{t(m.rail_rename)}</button>
              <button type="button" class="small" data-testid="rail-delete" aria-label={t(m.rail_delete_label, { name: item.name })} onclick={() => ondelete(item.id)}>×</button>
            {/if}
          {/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if onopenlink}
    <form
      class="link"
      data-testid="rail-open-link-form"
      onsubmit={(e) => {
        e.preventDefault();
        if (link.trim() !== '') onopenlink(link);
        link = '';
      }}
    >
      <input type="text" bind:value={link} aria-label={t(m.rail_open_link)} placeholder={t(m.rail_open_link_placeholder)} data-testid="rail-open-link" />
      <button type="submit" class="clear" data-testid="rail-open-link-go">{t(m.rail_open_link)}</button>
    </form>
  {/if}
  <div class="bottom">
    <button type="button" class="clear" data-testid="rail-clear-history" onclick={clearHistory}>{t(m.rail_clear_history)}</button>
    <button type="button" class="clear" data-testid="rail-import" title={t(m.rail_import_title)} onclick={() => fileInput.click()}>{t(m.rail_import)}</button>
    <button type="button" class="clear" data-testid="rail-export" title={t(m.rail_export_title)} onclick={onexport}>{t(m.rail_export)}</button>
    <input
      bind:this={fileInput}
      type="file"
      hidden
      multiple
      accept=".json,application/json"
      data-testid="rail-import-file"
      onchange={(e) => {
        const files = [...(e.currentTarget.files ?? [])];
        e.currentTarget.value = '';
        if (files.length > 0) onimport(files);
      }}
    />
  </div>
</aside>

<style>
  .rail {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    min-width: 0;
  }
  h2 {
    margin: 0;
    font-size: 1rem;
    font-weight: 600;
  }
  button,
  input {
    background: #1d2029;
    color: inherit;
    border: 1px solid #2b2f3b;
    border-radius: 4px;
    padding: 0.25rem 0.5rem;
    font: inherit;
  }
  .filters {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .filters button {
    font-size: 0.8rem;
    padding: 0.15rem 0.45rem;
  }
  .filters button[aria-pressed='true'] {
    border-color: #7fd1ae;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 0.2rem;
    max-height: 28rem;
    overflow-y: auto;
  }
  li {
    display: flex;
    flex-wrap: wrap;
    flex-shrink: 0;
    gap: 0.25rem;
    align-items: center;
  }
  li.current .load {
    border-color: #7fd1ae;
  }
  /* The name keeps a readable width: a narrow rail moves the row's buttons to a second line. */
  .load {
    flex: 1 1 8rem;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    text-align: left;
  }
  .thumb {
    flex: none;
    width: 3rem;
  }
  .label {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    overflow-wrap: anywhere;
  }
  .origin {
    color: #9aa1b2;
    font-size: 0.75rem;
  }
  .rename {
    flex: 1;
    min-width: 0;
  }
  .star {
    border-color: transparent;
    background: transparent;
    color: #e6b54f;
  }
  .small {
    font-size: 0.75rem;
    padding: 0.15rem 0.35rem;
  }
  .empty {
    color: #9aa1b2;
    font-size: 0.9rem;
    margin: 0;
  }
  .link {
    display: flex;
    gap: 0.25rem;
  }
  .link input {
    flex: 1;
    min-width: 0;
  }
  .bottom {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }
  .clear {
    font-size: 0.8rem;
  }
</style>
