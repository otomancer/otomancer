// The editor's parameter meanings and group names: Paraglide messages generated from the schema (English) and the
// `schema/i18n` overlays (the other languages), under the keys the schema generator derives from the ids.
import { groupKey, paramKey } from '@otomancer/schema';
import * as messages from '../paraglide/messages.js';
import type { MessageFunction } from './languages.ts';

const byKey = messages as unknown as Record<string, MessageFunction<Record<string, never>>>;

const lookup = (key: string): MessageFunction<Record<string, never>> => {
  const message = byKey[key];
  if (!message) throw new Error(`no message ${key}: run the schema generator and the Paraglide compile`);
  return message;
};

/** The one-line meaning of a parameter, by id (`filter.cutoff`). */
export const paramMessage = (id: string) => lookup(paramKey(id));

/** The name of a parameter group, by group id (`fx.drive`, `mod[0]`). */
export const groupMessage = (id: string) => lookup(groupKey(id));
