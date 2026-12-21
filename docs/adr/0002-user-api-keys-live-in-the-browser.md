# User API keys live in the browser; no proxy in v1

v1 is a static web app with no backend, and the user brings their own provider key. The key is kept in the browser: in `localStorage` by default, or in `sessionStorage` if the user unticks "Remember on this device". Generation requests go straight from the page to the provider. OpenAI's and Google's docs advise against keys in client-side code, and a reader will expect a proxy. We accept the exposure for three reasons: a proxy would mean running and paying for a server, holding users' keys or billing them; the app is free and open source; and the user owns both the key and the spend.

## Considered options

- **Backend proxy holding keys**: rejected for v1 (cost, operations, custody of secrets). Kept possible: every adapter takes `{ baseUrl, apiKey? }`, so a proxy is configuration only.
- **Session-only keys by default**: rejected. Pasting the key on every visit is too much friction for an instrument. It remains an opt-out.
- **Passphrase-encrypted store**: rejected. It does not protect against XSS or a hostile extension while unlocked, and it adds a prompt on every visit.

## Consequences

- The mitigations are part of the spec ([API keys and privacy v1](../privacy.md)):
  - no third-party scripts or resources, and a restrictive CSP;
  - keys in their own object, never exported;
  - advice to use a dedicated key with a spending limit;
  - OpenRouter OAuth PKCE with a pre-filled limit, for a user-owned, revocable key.
- The Plugin is not a browser: its keys live in the OS keychain or a private file ([API keys and privacy, Plugin](../privacy.md#plugin)), while its Generation calls still go straight from its page to the provider, with no proxy.
- Browser access stays undocumented for OpenAI and Gemini. A CORS change on their side breaks those providers until a proxy exists; the typed `network` error and OpenRouter are the fallback.
