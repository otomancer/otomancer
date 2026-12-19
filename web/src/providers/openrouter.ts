// "Connect with OpenRouter": OAuth PKCE (docs/privacy.md, OpenRouter connect). The app opens OpenRouter in a popup; the
// callback page (`oauth/openrouter.html`, on the app's origin) passes the `code` back over a `BroadcastChannel`, and
// the main tab exchanges it with the verifier only it holds. With the popup blocked, the same tab can go there instead:
// what is needed to finish then waits in `sessionStorage`. The popup copies `sessionStorage` when it opens, which is
// why nothing is written there before it does.

import type { FetchResponseLike } from './keyTest.ts';

export const AUTH_URL = 'https://openrouter.ai/auth';
export const EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
export const CALLBACK_PATH = 'oauth/openrouter.html';
export const CHANNEL = 'llm-synth.openrouter';
/** The spending limit, in USD, pre-filled on OpenRouter; the user can change it there. */
export const SPENDING_LIMIT = 5;
const PENDING = 'llm-synth.openrouter.pending';
const CODE = 'llm-synth.openrouter.code';

export interface SessionLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
export interface ChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(data: unknown): void;
  close(): void;
}
export interface PopupLike {
  opener: unknown;
  readonly location: { href: string };
  close(): void;
}

export interface ConnectEnvironment {
  /** The app's own address; the callback page sits under it. */
  readonly appUrl: string;
  /** An empty popup, opened inside the user's click; `null` when the browser blocks it. */
  open(): PopupLike | null;
  /** Leaves the app in this tab. */
  navigate(url: string): void;
  openChannel(): ChannelLike;
  readonly session: SessionLike;
  fetchFn(url: string, init?: { method: string; headers: Record<string, string>; body: string }): Promise<FetchResponseLike>;
  onKey(endpointId: string, key: string, remember: boolean): void;
  onFailure(reason: 'rejected' | 'network'): void;
}

export interface OpenRouterConnect {
  /** Call from a click. `blocked`: offer `redirect`, with a warning. */
  start(endpointId: string, remember: boolean): 'waiting' | 'blocked';
  /** The same-tab fallback: the app is left, and finishes in `resume` when it loads again. */
  redirect(endpointId: string, remember: boolean): Promise<void>;
  /** At start-up: finishes a same-tab connect, if one came back with a code. */
  resume(): Promise<void>;
  cancel(): void;
}

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const random = (): string => base64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));

export async function challengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

export function authUrl(callback: string, challenge: string, state: string): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({ callback_url: callback, code_challenge: challenge, code_challenge_method: 'S256', state, limit: String(SPENDING_LIMIT) }).toString();
  return url.href;
}

interface Pending {
  readonly endpointId: string;
  readonly remember: boolean;
  readonly verifier: string;
  readonly state: string;
}

function readPending(raw: string): Pending | null {
  try {
    return JSON.parse(raw) as Pending | null;
  } catch {
    return null;
  }
}

export function createOpenRouterConnect(env: ConnectEnvironment): OpenRouterConnect {
  const callback = new URL(CALLBACK_PATH, env.appUrl).href;
  let channel: ChannelLike | null = null;
  /** Bumped by `cancel` and by a new start, so an older attempt stops. */
  let attempt = 0;

  const forget = () => {
    env.session.removeItem(PENDING);
    env.session.removeItem(CODE);
  };
  function cancel() {
    attempt++;
    channel?.close();
    channel = null;
  }

  async function exchange(code: string, pending: Pending): Promise<void> {
    let failure: 'rejected' | 'network' = 'network';
    try {
      const response = await env.fetchFn(EXCHANGE_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code, code_verifier: pending.verifier, code_challenge_method: 'S256' }),
      });
      if (response.status >= 200 && response.status < 300) {
        const key = (JSON.parse(await response.text()) as { key?: unknown }).key;
        if (typeof key === 'string' && key !== '') return env.onKey(pending.endpointId, key, pending.remember);
      } else if (response.status === 400 || response.status === 403) failure = 'rejected';
    } catch {
      // the request or its answer: `network`
    }
    env.onFailure(failure);
  }

  return {
    start(endpointId, remember) {
      cancel();
      forget();
      const popup = env.open();
      if (popup === null) return 'blocked';
      popup.opener = null;
      const own = attempt;
      const pending: Pending = { endpointId, remember, verifier: random(), state: random() };
      channel = env.openChannel();
      channel.onmessage = (event) => {
        const message = event.data as { code?: unknown; state?: unknown } | null;
        // PKCE already makes a foreign code useless; the state, which OpenRouter returns, keeps other answers out.
        if (own !== attempt || typeof message?.code !== 'string' || message.state !== pending.state) return;
        cancel();
        void exchange(message.code, pending);
      };
      void challengeOf(pending.verifier).then((challenge) => {
        if (own === attempt) popup.location.href = authUrl(callback, challenge, pending.state);
      });
      return 'waiting';
    },
    async redirect(endpointId, remember) {
      cancel();
      forget();
      const pending: Pending = { endpointId, remember, verifier: random(), state: random() };
      env.session.setItem(PENDING, JSON.stringify(pending));
      env.navigate(authUrl(callback, await challengeOf(pending.verifier), pending.state));
    },
    async resume() {
      const code = env.session.getItem(CODE);
      const raw = env.session.getItem(PENDING);
      // No code at all: nothing came back (the user pressed Back, say).
      if (code === null || raw === null) return;
      forget();
      const pending = readPending(raw);
      if (pending === null) return;
      // Empty: OpenRouter sent the user back without authorizing.
      if (code === '') return env.onFailure('rejected');
      await exchange(code, pending);
    },
    cancel,
  };
}

export type CallbackOutcome = { kind: 'sent' } | { kind: 'redirect'; to: string } | { kind: 'nocode' };

/** What the callback page does with the address it was opened at. */
export function handleCallback(env: { url: string; session: SessionLike | null; openChannel: () => ChannelLike }): CallbackOutcome {
  const url = new URL(env.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  // A pending connect in this tab's own session: the app went there in this tab, so go back to it, authorized or not.
  const raw = env.session?.getItem(PENDING);
  if (raw) {
    env.session!.setItem(CODE, code && readPending(raw)?.state === state ? code : '');
    return { kind: 'redirect', to: new URL('../', url).href };
  }
  if (!code) return { kind: 'nocode' };
  const channel = env.openChannel();
  channel.postMessage({ code, state });
  channel.close();
  return { kind: 'sent' };
}
