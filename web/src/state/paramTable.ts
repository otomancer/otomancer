// Which rows the Edit table shows: search over id and meaning, a group filter, and "changed only".
import type { Definition, PatchJson } from '@otomancer/schema';
import { paramValue } from './params.ts';

export interface TableParam {
  readonly id: string;
  readonly group: string;
  readonly meaning: string;
}

export interface FilterInput<P extends TableParam> {
  readonly params: readonly P[];
  readonly patch: PatchJson;
  readonly definition: Definition;
  readonly query: string;
  /** A group id, or null for all. */
  readonly group: string | null;
  readonly changedOnly: boolean;
  /** More searchable text per parameter, such as its translated meaning. */
  readonly extraText?: (id: string) => string;
}

/** Indices of the Macros that have `id` as a target. */
export function macrosTargeting(patch: PatchJson, id: string): number[] {
  const hits: number[] = [];
  patch.macros.forEach((macro, i) => {
    if (macro.targets.some((t: { param: string }) => t.param === id)) hits.push(i);
  });
  return hits;
}

export function filterParams<P extends TableParam>(input: FilterInput<P>): P[] {
  const { patch, definition } = input;
  const query = input.query.trim().toLowerCase();
  const defaults = new Map(definition.params.map((p) => [p.id, p.default]));
  return input.params.filter((p) => {
    if (input.group !== null && p.group !== input.group) return false;
    if (query) {
      const text = `${p.id} ${p.meaning} ${input.extraText?.(p.id) ?? ''}`.toLowerCase();
      if (!text.includes(query)) return false;
    }
    if (input.changedOnly) {
      const changed = paramValue(patch, p.id) !== defaults.get(p.id) || macrosTargeting(patch, p.id).length > 0;
      if (!changed) return false;
    }
    return true;
  });
}
