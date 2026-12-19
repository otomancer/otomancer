import type { Definition } from '../types.ts';
import { memberName } from './names.ts';
import { groupLabel, groupOf } from './ui.ts';

/** A language's translation of the editor's parameter meanings and group names, keyed by parameter id and group id. */
export interface Overlay {
  readonly groups: Readonly<Record<string, string>>;
  readonly params: Readonly<Record<string, string>>;
}

export const paramKey = (id: string): string => `param_${memberName(id)}`;
export const groupKey = (id: string): string => `group_${memberName(id)}`;

/** The group ids in schema order, as the editor lists them. */
export function groupIds(def: Definition): string[] {
  return [...new Set(def.params.map((p) => groupOf(p.id)))];
}

/** Problems of an overlay against the schema: every id covered exactly once, no empty text. */
export function checkOverlay(def: Definition, overlay: Overlay): string[] {
  const problems: string[] = [];
  const cover = (kind: string, expected: readonly string[], given: Readonly<Record<string, unknown>>) => {
    for (const id of expected) {
      if (!(id in given)) problems.push(`missing ${kind} ${id}`);
      else if (typeof given[id] !== 'string' || (given[id] as string).trim() === '') problems.push(`empty ${kind} ${id}`);
    }
    for (const id of Object.keys(given)) if (!expected.includes(id)) problems.push(`unknown ${kind} ${id}`);
  };
  cover('group', groupIds(def), overlay.groups ?? {});
  cover('parameter', def.params.map((p) => p.id), overlay.params ?? {});
  return problems;
}

/**
 * Paraglide message files for the editor's parameters and groups, by language. English comes from the schema (its
 * meanings are also the JSON Schema descriptions the LLM receives); every other language from its overlay, which must
 * cover exactly the schema's ids.
 */
export function emitMessages(def: Definition, overlays: Readonly<Record<string, Overlay>>): Record<string, string> {
  const ids = groupIds(def);
  const build = (group: (id: string) => string, param: (id: string) => string): string => {
    const messages: Record<string, string> = { $schema: 'https://inlang.com/schema/inlang-message-format' };
    for (const id of ids) messages[groupKey(id)] = group(id);
    for (const p of def.params) messages[paramKey(p.id)] = param(p.id);
    return JSON.stringify(messages, null, 2) + '\n';
  };
  const out: Record<string, string> = { en: build(groupLabel, (id) => def.params.find((p) => p.id === id)!.meaning) };
  for (const [tag, overlay] of Object.entries(overlays)) {
    const problems = checkOverlay(def, overlay);
    if (problems.length > 0) throw new Error(`schema/i18n/${tag}.json: ${problems.join('; ')}`);
    out[tag] = build((id) => overlay.groups[id]!, (id) => overlay.params[id]!);
  }
  return out;
}
