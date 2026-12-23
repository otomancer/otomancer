// Browsing the rail: filters, search, order, and stepping through the list ([Library v1, Browsing](../../../docs/library.md#browsing)).
import type { RailItem } from './entry.ts';

export const FILTERS = ['all', 'history', 'favourites', 'factory', 'captured', 'imported', 'saved'] as const;
export type Filter = (typeof FILTERS)[number];

const matchesFilter = (item: RailItem, filter: Filter): boolean => {
  switch (filter) {
    case 'all':
      return true;
    case 'history':
      return item.origin === 'variation';
    case 'favourites':
      return item.favourite;
    case 'factory':
      return item.origin === 'factory';
    case 'captured':
      return item.origin === 'capture';
    case 'imported':
      return item.origin === 'imported';
    case 'saved':
      return item.origin === 'saved';
  }
};

/** The local text search covers the label name, the Prompt or instruction chain, the Explanation and the Macro names. */
const matchesQuery = (item: RailItem, query: string): boolean => {
  const needle = query.trim().toLowerCase();
  if (needle === '') return true;
  const p = item.provenance;
  return [item.name, p.prompt ?? '', ...(p.refinements ?? []), p.explanation ?? '', p.imageReading ?? '', ...(p.capture?.parents.map((q) => q.imageReading ?? '') ?? []), ...item.macroNames].some((text) => text.toLowerCase().includes(needle));
};

/** The rail's rows: filtered, searched, newest first (ties keep their incoming order, so factory Patches keep the asset's). */
export function visibleItems(items: readonly RailItem[], filter: Filter, query: string): RailItem[] {
  return items.filter((i) => matchesFilter(i, filter) && matchesQuery(i, query)).sort((a, b) => b.createdAt - a.createdAt);
}

export type StepResult = { readonly kind: 'load'; readonly item: RailItem } | { readonly kind: 'none' } | { readonly kind: 'refused'; readonly reason: 'morph' };

/**
 * ← / → : the previous (-1) or next (+1) row of `list`, the rail's visible list. It does not wrap. With no current row in
 * the list, → goes to the first row and ← to the last. Refused while Morph is engaged.
 */
export function stepTarget(list: readonly RailItem[], currentId: string | null, direction: -1 | 1, morphEngaged: boolean): StepResult {
  if (morphEngaged) return { kind: 'refused', reason: 'morph' };
  if (list.length === 0) return { kind: 'none' };
  const at = list.findIndex((i) => i.id === currentId);
  const to = at < 0 ? (direction === 1 ? 0 : list.length - 1) : at + direction;
  const item = list[to];
  return item ? { kind: 'load', item } : { kind: 'none' };
}
