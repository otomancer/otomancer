// Rejection reasons as shown to the user: the app's own reasons are translated, validator output stays raw text.
import * as m from '../paraglide/messages.js';
import { t } from '../i18n/i18n.svelte.ts';
import { REASONS } from '../library/transfer.ts';

const messages: Record<string, () => string> = {
  [REASONS.newer]: m.reason_newer,
  [REASONS.damaged]: m.reason_damaged,
  [REASONS.tooLarge]: m.reason_too_large,
  [REASONS.unknownLink]: m.reason_unknown_link,
  [REASONS.notLibraryLink]: m.reason_not_library_link,
  [REASONS.notTransfer]: m.reason_not_transfer,
  [REASONS.unreadableBackup]: m.reason_unreadable_backup,
  [REASONS.notEntry]: m.reason_not_entry,
};

export function reasonText(reason: string): string {
  const message = messages[reason];
  return message ? t(message) : reason;
}
