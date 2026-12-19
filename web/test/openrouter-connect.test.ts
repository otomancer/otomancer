import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authUrl, challengeOf, createOpenRouterConnect, handleCallback } from '../src/providers/openrouter.ts';
import type { ConnectEnvironment } from '../src/providers/openrouter.ts';

// RFC 7636, Appendix B.
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';

const storage = () => {
  const data: Record<string, string> = {};
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => void (data[k] = v), removeItem: (k: string) => void delete data[k] };
};

/** One BroadcastChannel name shared by every page of the origin. */
function channels() {
  const open = new Set<{ onmessage: ((e: { data: unknown }) => void) | null }>();
  return () => {
    const channel = {
      onmessage: null as ((e: { data: unknown }) => void) | null,
      postMessage: (data: unknown) => open.forEach((c) => c !== channel && c.onmessage?.({ data })),
      close: () => void open.delete(channel),
    };
    open.add(channel);
    return channel;
  };
}

function setup({ blocked = false, answer = { status: 200, body: { key: 'sk-or-NEW' } } as { status: number; body: unknown } } = {}) {
  const session = storage();
  const openChannel = channels();
  const popup = { opener: {} as unknown, location: { href: 'about:blank' }, close: () => void (popup.closed = true), closed: false };
  const calls: { url: string; body: unknown }[] = [];
  const navigated: string[] = [];
  const keys: [string, string, boolean][] = [];
  const failures: string[] = [];
  const env: ConnectEnvironment = {
    appUrl: 'https://synth.example/?x=1#p1.abc',
    open: () => (blocked ? null : popup),
    navigate: (url) => void navigated.push(url),
    openChannel,
    session,
    fetchFn: async (url, init) => {
      calls.push({ url, body: JSON.parse(init!.body!) });
      return { status: answer.status, text: async () => JSON.stringify(answer.body) };
    },
    onKey: (endpointId, key, remember) => void keys.push([endpointId, key, remember]),
    onFailure: (reason) => void failures.push(reason),
  };
  return { env, session, openChannel, popup, calls, navigated, keys, failures, connect: createOpenRouterConnect(env) };
}
/** For asserting that nothing happens. */
const settle = () => new Promise((r) => setTimeout(r, 10));
/**
 * Waits for something that does happen. The popup's address waits on `crypto.subtle.digest`, which runs on another
 * thread and takes as long as the machine lets it: a fixed pause is not enough under load.
 */
async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!done()) {
    assert.ok(Date.now() < deadline, 'it never happened');
    await new Promise((r) => setImmediate(r));
  }
}
const opened = (popup: { location: { href: string } }) => until(() => popup.location.href !== 'about:blank');

test('the S256 challenge matches the RFC 7636 example', async () => {
  assert.equal(await challengeOf(VERIFIER), CHALLENGE);
});

test('the auth URL carries the callback, the S256 challenge, the state and a 5 USD limit', () => {
  const url = new URL(authUrl('https://synth.example/oauth/openrouter.html', CHALLENGE, 'st'));
  assert.equal(url.origin + url.pathname, 'https://openrouter.ai/auth');
  assert.deepEqual(Object.fromEntries(url.searchParams), { callback_url: 'https://synth.example/oauth/openrouter.html', code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'st', limit: '5' });
});

test('popup: the code comes back over the channel, is exchanged with the verifier, and the key is handed over', async () => {
  const s = setup();
  assert.equal(s.connect.start('endpoint:1', false), 'waiting');
  assert.equal(s.popup.opener, null);
  await opened(s.popup);
  const sent = new URL(s.popup.location.href);
  const callback = new URL(sent.searchParams.get('callback_url')!);
  assert.equal(callback.origin + callback.pathname, 'https://synth.example/oauth/openrouter.html');

  // The callback page, on the same origin.
  const state = sent.searchParams.get('state')!;
  assert.equal(handleCallback({ url: `${callback.href}?code=CODE&state=${state}`, session: storage(), openChannel: s.openChannel }).kind, 'sent');
  await until(() => s.keys.length > 0);
  assert.equal(s.calls[0]!.url, 'https://openrouter.ai/api/v1/auth/keys');
  const body = s.calls[0]!.body as { code: string; code_verifier: string; code_challenge_method: string };
  assert.equal(body.code, 'CODE');
  assert.equal(body.code_challenge_method, 'S256');
  assert.equal(await challengeOf(body.code_verifier), sent.searchParams.get('code_challenge'));
  assert.deepEqual(s.keys, [['endpoint:1', 'sk-or-NEW', false]]);
  assert.deepEqual(s.session.data, {}, 'the verifier does not stay behind');
});

test('a code with another state, or none, is ignored, and Cancel stops listening', async () => {
  const s = setup();
  s.connect.start('endpoint:1', true);
  await opened(s.popup);
  handleCallback({ url: 'https://synth.example/oauth/openrouter.html?code=C&state=other', session: storage(), openChannel: s.openChannel });
  await settle();
  assert.deepEqual(s.calls, []);
  handleCallback({ url: 'https://synth.example/oauth/openrouter.html?code=C', session: storage(), openChannel: s.openChannel });
  await settle();
  assert.deepEqual(s.calls, []);
  s.connect.cancel();
  handleCallback({ url: `https://synth.example/oauth/openrouter.html?code=C&state=${new URL(s.popup.location.href).searchParams.get('state')}`, session: storage(), openChannel: s.openChannel });
  await settle();
  assert.deepEqual(s.calls, []);
});

test('a refused exchange is reported and no key is stored', async () => {
  const s = setup({ answer: { status: 403, body: { error: { message: 'Invalid code' } } } });
  s.connect.start('endpoint:1', true);
  await opened(s.popup);
  handleCallback({ url: `https://synth.example/oauth/openrouter.html?code=C&state=${new URL(s.popup.location.href).searchParams.get('state')}`, session: storage(), openChannel: s.openChannel });
  await until(() => s.failures.length > 0);
  assert.deepEqual(s.keys, []);
  assert.deepEqual(s.failures, ['rejected']);
});

test('popup blocked: nothing navigates until the same-tab redirect is confirmed; the app resumes with the code', async () => {
  const s = setup({ blocked: true });
  assert.equal(s.connect.start('endpoint:1', true), 'blocked');
  await settle();
  assert.deepEqual(s.navigated, []);
  await s.connect.redirect('endpoint:1', true);
  const sent = new URL(s.navigated[0]!);
  const callback = sent.searchParams.get('callback_url')!;

  // The same tab comes back to the callback page: it keeps the code and returns to the app.
  const outcome = handleCallback({ url: `${callback}?code=CODE&state=${sent.searchParams.get('state')}`, session: s.session, openChannel: s.openChannel });
  assert.deepEqual(outcome, { kind: 'redirect', to: 'https://synth.example/' });
  await createOpenRouterConnect(s.env).resume();
  assert.deepEqual(s.keys, [['endpoint:1', 'sk-or-NEW', true]]);
  assert.deepEqual(s.session.data, {});
});

test('resume with nothing pending, or an abandoned redirect, does nothing', async () => {
  const s = setup();
  await s.connect.resume();
  await s.connect.redirect('endpoint:1', true);
  await s.connect.resume();
  assert.deepEqual(s.calls, []);
  assert.deepEqual(s.failures, []);
  // Starting a popup forgets the abandoned redirect, so the popup's copy of the session does not look like one.
  s.connect.start('endpoint:1', true);
  assert.deepEqual(s.session.data, {});
});

test('a callback without a code says so', () => {
  assert.equal(handleCallback({ url: 'https://synth.example/oauth/openrouter.html', session: storage(), openChannel: channels() }).kind, 'nocode');
});

test('same tab: a denial, or a code with another state, returns to the app, which reports it without an exchange', async () => {
  for (const query of ['', '?code=C', '?code=C&state=other']) {
    const s = setup({ blocked: true });
    await s.connect.redirect('endpoint:1', true);
    const outcome = handleCallback({ url: `https://synth.example/oauth/openrouter.html${query}`, session: s.session, openChannel: s.openChannel });
    assert.deepEqual(outcome, { kind: 'redirect', to: 'https://synth.example/' }, query);
    await createOpenRouterConnect(s.env).resume();
    assert.deepEqual(s.calls, []);
    assert.deepEqual(s.failures, ['rejected']);
    assert.deepEqual(s.session.data, {});
  }
});
