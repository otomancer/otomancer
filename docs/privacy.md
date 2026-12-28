# API keys and privacy — v1

Status: decided by *API key handling and privacy*. Terms follow `CONTEXT.md`. This document covers how the static web app holds the user's provider credentials, how the user connects a provider, what the app discloses about data leaving the browser, and how the site is hardened. Why keys live in the browser at all: [ADR 0002](adr/0002-user-api-keys-live-in-the-browser.md).

## Key storage

- **Remember on this device.** The key field has a checkbox, **on** by default:
  - on: the key is kept in `localStorage`;
  - off: the key is kept in `sessionStorage` and is gone when the tab closes (for a shared computer).
- **Separate object.** Keys live in their own versioned object (`keys`), separate from the Settings object ([architecture](architecture.md#settings)). They never appear in an export, a Library backup, a share link, a Generation record or a log.
- **Display.** A saved key is shown masked, with only its last 4 characters.
- **Several tabs.** Tabs pick up a key change through the `storage` event.
- **Not v1**: passphrase encryption (it does not protect against XSS while unlocked and adds friction on every visit), syncing across devices, several keys for the same provider (work/personal).

## Providers and endpoints

- **First-party providers**: one key each, for Anthropic, OpenAI and Gemini.
- **OpenAI-compatible**: a small list of **saved endpoints**, each with a base URL and an optional key. Presets:

  | Preset | Base URL | Key |
  |---|---|---|
  | OpenRouter | `https://openrouter.ai/api/v1` | required (pasted or [connected](#openrouter-connect)) |
  | Ollama | `http://localhost:11434/v1` | optional |
  | llama.cpp | `http://localhost:9931/v1` | optional |
  | LM Studio | `http://localhost:1234/v1` | optional |
  | Custom | user-entered | optional |

  llama.cpp's default port is 9931 in its server README and source (checked on 2026-12-19; its container examples and older releases use 8080, and the URL is editable). A base URL is `https://` to any host, or `http://` to `localhost` or `127.0.0.1` only, with no user name, password, query or fragment. A key stays with the origin it was saved for: it is filed in `keys` under the endpoint and that origin, so no other server can be sent it, also when another tab changes the URL; changing an endpoint's URL to another origin forgets it.

- **Where each part lives.** The endpoint list (preset, name, base URL) and the active provider are settings in the Settings object. Only key values go in the `keys` object. "Remember on this device" applies per key, so unticking it never loses an endpoint.
- **Active provider.** The one chosen in Settings, as before. The model field accepts any id; models outside the curated list are labelled "untested" ([Test and evaluation strategy](testing.md#model-bar)).
- **Adapter config.** Every adapter, first-party ones included, receives `{ baseUrl, apiKey? }`, with the official base URL as the default. A later backend proxy is therefore configuration only, with no key in the browser. v1 has no proxy UI.

## Connecting a provider

- **No forced onboarding.** The app works without a key. The existing banner ([UI v1](ui.md)) says Generation is off and "Add key" opens Settings › Providers.
- **Test on save.** Saving a key or endpoint runs an authenticated call that spends no tokens:

  | Provider | Test call |
  |---|---|
  | Anthropic | `GET /v1/models` (with `anthropic-dangerous-direct-browser-access: true`) |
  | OpenAI | `GET /v1/models` |
  | Gemini | `GET /v1beta/models` |
  | OpenRouter | `GET /api/v1/key`; it also returns the key's limit and remaining credit, shown in Settings |
  | Local runtimes | `GET /v1/models`; the installed models fill a menu |

  A local endpoint with no model yet takes the first one listed. OpenRouter's menu comes from its public `GET /api/v1/models`, and it starts on `openai/gpt-6.2-sol`; every model of a saved endpoint is labelled "untested".

  **Browser access (CORS), checked on 2026-12-19** with a preflight (`OPTIONS`) from a foreign origin, asking for the headers each call sends. All four answered 200/204 and allowed them: Anthropic (`x-api-key`, `anthropic-version`, `anthropic-dangerous-direct-browser-access`; any origin), OpenAI (`authorization`; any origin), Gemini (`x-goog-api-key`, which is why the Gemini key travels in that header and never in the URL; the requesting origin is echoed) and OpenRouter (`Authorization`; any origin). Only Anthropic documents browser-direct access, so this is a fact about today's behaviour, not a promise; the typed `network` result is the fallback if a provider changes it. The Generation calls were checked the same way on the same day: Anthropic's `POST /v1/messages` allows `x-api-key`, `anthropic-version`, `anthropic-dangerous-direct-browser-access` and `content-type`; Gemini's `POST /v1beta/interactions` allows `x-goog-api-key` and `content-type` but answers 403 to a preflight that also asks for `api-revision`, so the adapter does not send it. OpenRouter's `POST /api/v1/auth/keys` and `POST /api/v1/chat/completions` answered the same preflight with any origin allowed. Real error shapes, seen with an invalid key: Anthropic and OpenAI answer 401, Gemini answers 400 with reason `API_KEY_INVALID`. The "organization blocks browser calls" result is not reproducible without such an organization: Anthropic documents it as a 401 whose message begins `CORS requests are not allowed for this Organization` (checked on 2026-12-19); a 401 or 403 with that message counts, and any other 401/403 is "key rejected".
- **Typed result.** The test reports one of:
  - ok;
  - key rejected;
  - blocked by CORS or the network;
  - browser calls blocked by the organization (Anthropic organizations with ZDR or similar settings).

  The same call tells which curated models the key can use.
- **Removal.** Each provider has "Forget", and there is a "Forget all keys". Clearing the Library never touches keys, and forgetting keys never touches the Library.
- **During use.** A key rejected later (revoked, expired) follows the Generation contract: an `auth` error, "key rejected", a link to Settings, no retry ([Generation contract](generation-contract.md)).

## OpenRouter connect

v1 ships **"Connect with OpenRouter"** (OAuth PKCE), so the user gets a user-owned, revocable key without pasting one.

1. The app opens `https://openrouter.ai/auth?callback_url=…&code_challenge=…&code_challenge_method=S256&state=…&limit=5` in a **popup or new tab**. `limit` pre-fills a 5 USD spending limit, which the user can change; `state` comes back on the callback, and an answer without the same `state` is ignored ([OpenRouter's PKCE guide](https://openrouter.ai/docs/guides/overview/auth/oauth), checked on 2026-12-19).
2. The `callback_url` is a small page of its own on the app's origin, `oauth/openrouter.html`, with the same CSP and `referrer: no-referrer`. It reads `code`, passes it to the main tab over a `BroadcastChannel`, and closes itself. The popup is opened empty inside the click and its `opener` is cut before it navigates.
3. The main tab exchanges `code` and `code_verifier` at `POST https://openrouter.ai/api/v1/auth/keys` and stores the key under the rules of [Key storage](#key-storage).
4. If the popup is blocked, the app falls back to a same-tab redirect and warns first that sound and runtime state (Morph position, Latch, an unsaved thread) will be lost. The verifier then waits in `sessionStorage`; the callback page leaves the code there too and returns to the app, which finishes the exchange and removes both. A denial, or a `state` that does not match, also returns to the app, which says the authorization was refused.

The flow never reloads the main tab otherwise, so sound and runtime state survive.

## Local runtimes

- **Loopback only.** v1 reaches local runtimes over HTTP only on `localhost` and `127.0.0.1`. A server elsewhere on the LAN, or remote, is reached over HTTPS (for example through a reverse proxy). LAN addresses over plain HTTP are not supported in v1: they would need `http:` in `connect-src` and Chrome's `local-network` permission.
- **Chrome's loopback permission.** Since Chrome 142, a public HTTPS page calling `localhost` triggers a permission prompt. The specification and MDN name the permission for loopback addresses `loopback-network`, and `local-network-access` is its older combined alias (checked on 2026-12-19).
  - For a loopback base URL (`localhost`, `127.0.0.1` or `[::1]`, over HTTP or HTTPS), the adapter and the test on save pass `targetAddressSpace: 'loopback'` to `fetch`.
  - Before the first call (the test on save), Settings tells the user that Chrome will ask to access local devices and that they should allow it.
  - If the permission is denied, the typed `network` error explains how to re-enable it in the site settings. A refused, stopped and CORS-blocked call look alike to the page, so the test on save also asks `navigator.permissions.query({ name: 'loopback-network' })` to tell a denial apart (never the older name, on which some Chrome versions crash), and a failed Variation of a local endpoint names all the causes.
  - Firefox (tier 2) has its own local-network prompt. It gets no dedicated handling beyond the typed error.
- **Origin help.** When a local endpoint fails with a network or CORS error, a help panel specific to the preset shows the fix. The app's origin is already filled in, and each command has a "Copy" button:
  - **Ollama**: `OLLAMA_ORIGINS=<app origin>`, with the steps for Linux (`systemctl edit ollama`, `Environment="OLLAMA_ORIGINS=…"`), macOS (`launchctl setenv`) and Windows (a user environment variable);
  - **LM Studio**: turn on "Enable CORS" in the server settings, or run `lms server start --cors`;
  - **llama.cpp**: it accepts any origin by default, except when started with tools or MCP servers, where the default is `localhost`; the panel suggests `--cors-origins <app origin>`, which covers both.

  All three OS variants are shown. The app does not detect the OS.

## Disclosure

There is no first-run modal. The disclosure appears in two places, and is localized like the rest of the UI.

**Next to the key field**, visible before saving:

- For a cloud provider: "Your key stays in this browser and is sent only to ‹provider›. Each Generation sends ‹provider› your Prompt or instruction and, for a Refinement, the current Patch and your earlier Prompts." Then a "Details" link.
- For a local endpoint: "Requests go to the server on your computer; nothing leaves your machine through the app."

Which of the two a saved endpoint shows follows its URL, not its preset: a loopback address is local, and any other host is named as the recipient (OpenRouter by name only for its own origin).

**Settings › Privacy** says:

- **What each request contains**: the system prompt and worked examples, the Prompt or instruction, the Variation direction, and, for a Refinement, the current Patch and the text chain of earlier Prompts. Nothing else ([Generation contract](generation-contract.md)).
- **No server of ours**: the app has no backend, no analytics and no telemetry.
- **Sharing**: a share link carries the Patch in the URL fragment, which the host never sees. Provenance is off by default ([Library v1](library.md)).
- **Backups**: a Library backup includes Prompts, thumbnails of Reference images, usage and costs, but never settings or keys.
- **Provider policies**: each provider's own data policy applies, with a link per provider.
- **Advice**: create a dedicated key with a spending limit, with links to each provider's key page (Anthropic workspace spend limits, OpenAI project limits, OpenRouter credit limits).

The disclosure does not claim that a Gemini key can be locked to the app's site: referrer restrictions are documented for Google Cloud keys in general but not confirmed for the Gemini API.

## Site hardening

- **No third parties.** The app loads no third-party scripts, styles, fonts or CDN resources, and has no analytics. Fonts are self-hosted, which binds *Localization in seven languages* for CJK fonts.
- **Content Security Policy** in a `<meta>` tag:

  ```
  default-src 'self';
  script-src 'self' 'wasm-unsafe-eval';
  connect-src 'self' https: http://localhost:* http://127.0.0.1:*;
  object-src 'none';
  base-uri 'none'
  ```

  This string is the **minimum**. Anything the build turns out to need (`style-src` for inline styles, `img-src blob: data:` for generated covers, a script hash for an inline bootstrap) is added only with a justification in this document. `'unsafe-eval'` and third-party origins are never added.

  **Review at ticket 19 (Settings and keys):** the Settings screen, the key test calls (`fetch` to `https:` origins, covered by `connect-src https:`) and the provider links (plain `<a>` navigations, which CSP does not restrict) needed nothing beyond the minimum, so the string is unchanged.

  **Review at ticket 24 (OpenAI-compatible endpoints):** the string is unchanged. Endpoint and OpenRouter calls are `fetch` to `https:` origins or to `http://localhost` / `http://127.0.0.1`, which `connect-src` already allows (and which is why plain HTTP to `[::1]` or a LAN address is refused when the URL is entered). Opening OpenRouter is a navigation, which CSP does not restrict. The callback page loads its own script and styles from the app's origin and carries the same policy. `targetAddressSpace` is a `fetch` option and needs no directive.

  **Review at ticket 25 (visualizations and procedural covers):** the string is unchanged, with no `img-src` or `style-src` addition. Covers are inline SVG coloured by presentation attributes, not images or inline `style` attributes, and the scope, spectrum and level meter draw on `<canvas>`.

  The Vite **dev server** is the one exception: it injects component CSS as inline `<style>` elements and talks to its HMR websocket, so its copy of the page adds `style-src 'self' 'unsafe-inline'` and `ws://localhost:*` / `ws://127.0.0.1:*` to `connect-src`. Only `vite` in dev mode does this (`web/vite.config.ts`); `vite build`, `vite preview` and everything deployed carry the minimum above, and the Playwright smoke test runs against the preview.

  `frame-ancestors` is added as an HTTP header (`web/public/_headers`, Cloudflare Pages), because a `<meta>` CSP ignores it. `connect-src` cannot be a closed list, because OpenAI-compatible endpoints have arbitrary URLs.

## Plugin

The Plugin's window (Linux, Windows from 1.3.0, and macOS in `main`, not yet released; [Plugin window](plugin-window.md)) is the same app in a webview, with Generation: the Prompt, Variations and Refinement. What changes is where keys live and what the page may reach. The web view's own storage is not used for keys: it would be per page, not shared between instances, and not protected by the system.

- **Where keys live.** The native side of the Plugin holds the keys object (the same versioned object as in the web app, apart from the settings and the Library). On Linux it is one secret in the user's keyring through libsecret (the Secret Service: GNOME Keyring, KWallet), found when the window needs it; where there is no keyring running, or no libsecret, it is the file `keys.json` in the Plugin's per-user folder (`~/.local/share/Otomancer/`, `$XDG_DATA_HOME/Otomancer/`), created readable and writable by the user alone (mode 0600) and replaced by writing a new one aside. A key saved in the file moves to the keyring the next time the keyring takes a save, and the file is then deleted. Keys are shared by every instance and every Plugin host on the machine, read when a window opens, and survive restarting the DAW. A key added in one window shows in another window when that one is opened again, not while it is open. The keyring is asked on a thread of its own, so a locked keyring waiting for a password does not stop the DAW; the window waits for it when it opens. macOS keeps them in the login Keychain (next bullet).
- **On Windows** the keys object is kept in Credential Manager (generic credentials of the user, kept for this machine, named `Otomancer/keys/0`, `/1`, ...), and **never in a file**: a plain file is not the fallback there, as it is on Linux. A credential holds at most 2560 bytes, so the object is split over as many as it needs; the pieces of a new save are written under other names than the saved keys' and a head credential naming them (with a count and a checksum) is switched last, so a save that fails at any point leaves the previous keys readable, and a read never gives keys made of two saves. A named mutex of the user's session serializes saves, reads and forgetting across instances and DAWs (a wait of ten seconds at most, then the call fails). If Credential Manager does not take a save, the save fails and the page says so, and the key works until the window closes. Keys are shared by every instance and every Plugin host of the Windows user, read when a window opens, and survive restarting the DAW and the PC. Any program running as the same Windows user can read them from Credential Manager; they are encrypted at rest for that user, which is all that this store gives.
- **On macOS** (the window is not released yet) the keys object is one generic-password item in the user's login Keychain (service `app.otomancer.otomancer.keys`, account `keys`), made through the legacy file-based keychain API: the data protection keychain, which an unsigned program cannot use (it answers -34018, the macOS spike #34), is not used. The calls are made by the **Plugin host's process** (Reaper, Bitwig), not by a program of the Plugin's own, on the keys' own thread, so the DAW's main thread never waits on the Keychain. What follows from that and from the ad hoc signature (every build of the Plugin has another identity, and nothing is notarized):
  - **An upgrade of the Plugin** changes nothing for the Keychain: the program that made the item and asks for it is the same DAW, whose own signature does not change. The new build finds the keys with no dialog. (CI cannot show this with a DAW; it shows it with a second process of the same identity, and the test says that.)
  - **Another DAW** (Bitwig after Reaper) is another program. On macOS runners a program of another ad hoc identity waited on a dialog that nobody could answer (the spike, and this test's runs), so there it cannot read the item; on a real Mac the user is asked ("... wants to use your confidential information stored in 'Otomancer provider keys'") and "Always Allow" answers it for that DAW for good. An item made with an access list open to any application was tried on a runner in three ways and did not let another program read it, so the Plugin does not offer it. Until the dialog is answered the keys cannot be read in that DAW. This is the owner's M2.
  - **Keys that cannot be read are never replaced.** A window whose read of the keys failed (the dialog, a locked keychain, a file that cannot be read) shows no keys and says so in a message ("The saved keys could not be read ..."), and the instance refuses every save until a read works or the keys are forgotten on purpose (Settings, or deleting the item "Otomancer provider keys" in Keychain Access): a key entered meanwhile stays in the window until it closes and is reported as not saved. The same holds on Linux and Windows for a read that fails; where a keychain answers "no keys" it is a read that worked. Forgetting fails while the keychain still holds the keys or will not say.
  - **A Keychain call that does not answer within ten seconds** (that dialog; a locked keychain asking for its password) is given up on: a read then says the keys could not be read (never that there are none, so nothing is saved over them), and a save fails. One call is outstanding at a time, so a dialog nobody answers never piles up threads, and the Plugin stays loaded in the host from then on, so that the call cannot return into code that is gone. Answer the dialog, then close and open the window.
  - **A save the Keychain refuses** (the user said no) fails and is **not** written to a file. Only where there is no usable Keychain at all (no login keychain, no session to ask) are the keys put in the file `keys.json` in `~/Library/Application Support/Otomancer/` (mode 0600, as on Linux without a keyring).
  - **A `keys.json` left by a build without the Keychain** (the first macOS window had none and kept the keys only there) is moved when the keys are read: the Keychain takes the text, it is read back, and only if it is byte for byte the same is the file deleted; any other outcome leaves the file as it was and the keys are read from it.
  - Any program of the same user that the dialog is answered for can read the item, as any program of the user can read a file that only the user can read; what the Keychain adds is that the keys are encrypted at rest and are in no file, backup of the folder or synced folder.
- **Never in the page's storage.** The page reads the keys object once, before it starts, and hands it back whole when it changes, through the bridge; `localStorage` and `sessionStorage` hold no key, and a key to be remembered nowhere ("Remember on this device" off) stays in the page's memory until the window closes and is never given to the native side. The key values are in the page's memory while the window is open, because the page makes the calls. Keys are not in the Library, a backup, a share link, a Generation record or a log, and the native side never logs them.
- **Calls.** The calls to a provider are the web app's: `fetch` from the page with the same adapters, key in the request header and nowhere else. A native proxy is the fallback if a provider fails from the webview (its origin is not the web app's, so a provider's CORS rules may differ); none exists yet (a fake-key probe found no refusal from Anthropic, OpenAI or Gemini, from the Linux webview's origin and, on 2026-12-24, from Windows' `https://choc.localhost`, [Plugin window](plugin-window.md#generation)). On Linux a Generation is cancelled by closing the window, whose helper process and calls die with it. On Windows the window shows the turn as interrupted when it opens again, but that the provider call itself stops when WebView2 is torn down has not been checked: the call may run to its end on the provider's side.
- **What leaves the machine.** Only what leaves the web app: the Prompt or instruction, the examples and system prompt, and for a Refinement the current Patch and the text chain of earlier Prompts, sent to the provider the user chose, and the token-free key test call, and a Reference image, if one is attached: a reduced copy (JPEG, long side at most 768 px, no metadata, GPS position included), made in the page, to the provider the user chose or, for a local endpoint, to the server on this computer. The original file never leaves the page. The prepared copy stays in the page's memory, never in the note the instance keeps of a Generation in flight (a closed window leaves only the fact that there was an image), nor in a file. The thumbnail (long side 256 px) is kept in the Generation record, a file in the Library folder (`Library/generations/`), shared by every instance and in a Library backup, never in a share link or a single-sound export. Files can be chosen with the file picker only: paste and drag and drop are not offered, and a file dropped on the window is ignored ([Plugin window](plugin-window.md#images)). Nothing is sent to us: the Plugin has no backend, analytics or telemetry. The Plugin's audio, the Library and the settings stay on the machine. The disclosure next to the key field and Settings > Privacy say so, with "this computer" where the web app says "this browser", and show where the keys are kept right now.
- **Plugin's Content Security Policy** in the page's `<meta>` tag (a test keeps it equal to this block):

  ```
  default-src 'self';
  script-src 'self';
  connect-src 'self' https: http://localhost:* http://127.0.0.1:*;
  object-src 'none';
  base-uri 'none'
  ```

  It is the web app's minimum without `'wasm-unsafe-eval'`: the page has no WASM core (the instance renders the sound), so a Variation's loudness is **not** corrected in the Plugin, and is shown as the model made it. Links in Settings > Privacy are shown as addresses to copy, since the window opens no page, and OpenRouter connect (a pop-up and a page that reloads) is not offered: the OpenRouter key is pasted.
- **The diagnostic log (Windows and macOS).** The Plugin writes `%APPDATA%\Otomancer\Logs\ui.log` on Windows and `~/Library/Logs/Otomancer/ui.log` on macOS (and `ui.1.log`, the file before it; on macOS the window's helper process writes to the same file, and its error output to `ui-helper.err` beside it), on the machine only: nothing is sent anywhere, and it is shared only if the user attaches it to a bug report. It records the host (its name, version and vendor), the host's calls to the Plugin and the answers, on macOS also the numbers, owner process ids and layers of the windows around the host's window and the panel (never a window's title, name or content) when the panel is shown, covered or stuck, the WebView2 steps (runtime version, window handles and sizes, times) and the module's path. It never holds what the page says or sends (a Prompt, a key, a Patch, a Library entry), the contents of any address, or an image. An address the webview refuses is logged as `scheme://host/` (only `scheme:` for `data:`, `mailto:`, `blob:`, `javascript:`), and a page's request for a file that is not the page's is logged cut short and a few times. The user's profile and `AppData` folders are written `%USERPROFILE%` and `%APPDATA%`, and the macOS home folder `~` (the one `HOME` names, and, whatever `HOME` says, any `/Users/<name>`: a host in a sandbox has a `HOME` inside a container, and paths the system gives back still hold the name). A name that is not in a path of those forms is not found: the log is the user's to read before sending it. Each file is kept under 1 MB; at that size the log becomes `ui.1.log` and the one before is deleted. The user can delete both at any time; the Plugin makes them again. The executable's file name and the process and thread numbers are in every line, as in any such log.
- **Test hooks.** `OTOMANCER_KEYCHAIN=off` makes the Plugin ignore the keyring and use the file only (on Windows, which has no file, it keeps no keys); the tests and the validators set it, so they never reach a real keyring (`plugin/tests/CMakeLists.txt` sets it for every test that does not set its own). `OTOMANCER_KEYCHAIN_NAME` replaces the name of the Windows credentials (`Otomancer/keys`) and, with `OTOMANCER_TESTING` set (the macOS Plugin honours neither override otherwise, so nothing in a player's environment can point it at another item), of the macOS Keychain item's service: the tests that use the real Credential Manager or Keychain give it a name of their own and delete it before and after (on macOS CI also removes it after the run, whatever happened). `OTOMANCER_KEYCHAIN_DEADLINE_MS` (macOS, with `OTOMANCER_TESTING`) replaces the ten seconds a Keychain call may take. The macOS Keychain test (`plugin_macos_keychain_test`) runs only where it is asked to (`OTOMANCER_REAL_KEYCHAIN_TEST=1`, or in CI `OTOMANCER_REQUIRE_REAL_KEYCHAIN=1`, which makes it fail rather than skip): it touches the login keychain of whoever runs it.

## Tests

In CI ([Test and evaluation strategy](testing.md)):

- a cross-module TypeScript test checks that no key reaches a Library backup, a single-sound export, a share link or a Generation record;
- the Playwright smoke test runs with the production CSP enforced; any CSP violation fails it.
