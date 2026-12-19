// The script of `oauth/openrouter.html`, where OpenRouter sends the user back with a `code` (docs/privacy.md,
// OpenRouter connect): pass it to the main tab and close, or, after the same-tab fallback, return to the app.

import * as m from '../paraglide/messages.js';
import { t } from '../i18n/i18n.svelte.ts';
import { CHANNEL, handleCallback } from '../providers/openrouter.ts';
import type { ChannelLike, SessionLike } from '../providers/openrouter.ts';

function session(): SessionLike | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

const outcome = handleCallback({
  url: window.location.href,
  session: session(),
  openChannel: () => new BroadcastChannel(CHANNEL) as unknown as ChannelLike,
});

if (outcome.kind === 'redirect') window.location.replace(outcome.to);
else {
  document.title = t(m.oauth_title);
  document.getElementById('message')!.textContent = t(outcome.kind === 'sent' ? m.oauth_done : m.oauth_nocode);
  // Works for a window the app opened; otherwise the message stays.
  if (outcome.kind === 'sent') window.close();
}
