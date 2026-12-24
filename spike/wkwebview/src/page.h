// The spike's page: one small HTML document, served to the webview by choc's fetchResource. Throwaway.
#pragma once

namespace wkspike {

inline constexpr const char* kPage = R"HTML(<!doctype html>
<html><head><meta charset="utf-8"><title>WKWebView spike</title>
<style>
 body { font: 13px -apple-system, Helvetica, sans-serif; margin: 8px; background: #1d2230; color: #e6e9f2; }
 h1 { font-size: 15px; margin: 0 0 6px; } fieldset { border: 1px solid #3a4258; margin: 6px 0; padding: 6px 8px; }
 legend { color: #9db4ff; } input, select, textarea, button { font: inherit; background: #10131c; color: inherit; border: 1px solid #4a5472; padding: 3px 5px; }
 input[type=text], input[type=password], textarea { width: 96%; } textarea { height: 3.4em; }
 pre { margin: 4px 0 0; max-height: 150px; overflow: auto; background: #10131c; padding: 4px; white-space: pre-wrap; user-select: text; }
 #info { color: #b8ffb0; } .bad { color: #ff9a9a; } code { user-select: text; color: #ffe08a; }
</style></head><body>
<h1 id="title">WKWebView spike</h1>
<div id="info">waiting for the native side...</div>
<fieldset><legend>The log file (send this file back)</legend>
 <code id="logpath">...</code> <button id="reveal">Show it in Finder</button>
 <div>Everything the spike does is written there, by every process (the DAW's and the helper's), one line each.</div>
</fieldset>
<fieldset><legend>1. Window: open, close, reopen, resize, two instances</legend>
 Page size now: <b id="size"></b> (CSS px). Drag the DAW window's edge: it must follow, and this must change.
 Frames drawn: <b id="frames">0</b> (must keep rising while the window is visible).
</fieldset>
<fieldset><legend>2. Keyboard</legend>
 Text field (must take every key, space included): <input type="text" id="text" placeholder="type here, with spaces">
 <div>Policy for keys outside the text field:
  <select id="policy"><option value="release">release: give the focus back to the host</option>
   <option value="forward">forward: keep the focus, hand the space bar to the host (in-process only)</option>
   <option value="none">none: do nothing (what the webview does alone)</option></select>
  Focus goes to: <select id="target"><option value="parent">the host's plugin view</option><option value="root">the host window's content view</option></select></div>
 <div>Keys that reached this page outside the text field (click on the background, then press space in the DAW: with "release" nothing should show here, and the DAW should play/stop):</div>
 <pre id="keys"></pre>
</fieldset>
<fieldset><legend>3. fetch POST with a streamed answer</legend>
 <select id="preset"></select>
 <div>URL <input type="text" id="url"></div>
 <div>Headers (one per line) <textarea id="headers"></textarea></div>
 <div>Body <textarea id="body"></textarea></div>
 <div>Your key, if the preset needs one (used for this request only, never stored, never logged): <input type="password" id="key"></div>
 <button id="run">Run</button> <button id="stop">Abort</button>
 <pre id="out"></pre>
</fieldset>
<fieldset><legend>4. Keychain (a test value under a name of the spike's own)</legend>
 <button data-op="write">Write</button> <button data-op="read">Read</button> <button data-op="delete">Delete</button>
 &nbsp; data-protection keychain (expected to be refused without a signature):
 <button data-op="write-dp">Write</button> <button data-op="read-dp">Read</button> <button data-op="delete-dp">Delete</button>
 <div>The value is the fixed text "spike-test-value", not a secret. macOS may show a dialog that asks for your login password or
 "Allow": say what it asked and what you chose. After restarting the DAW, press Read again: does it still work, and does it ask?</div>
 <pre id="kc"></pre>
</fieldset>
<script>
const $ = (id) => document.getElementById(id);
const isText = (e) => e && (e.tagName === 'INPUT' && e.type !== 'button' || e.tagName === 'TEXTAREA');
let frames = 0; (function tick() { frames++; $('frames').textContent = frames; requestAnimationFrame(tick); })();
let inst = '?';
async function native(name, ...args) { return window[name] ? window[name](...args) : undefined; }
const plog = (s) => native('spikeLog', 'page[' + inst + ']: ' + s);
let sizeTimer = 0;
function size() { $('size').textContent = innerWidth + ' x ' + innerHeight; clearTimeout(sizeTimer); sizeTimer = setTimeout(() => plog('size ' + innerWidth + 'x' + innerHeight), 250); }
addEventListener('resize', size); size();

let boot = null;
(async function bootstrap() {
  for (let i = 0; i < 100 && !window.spikeInfo; i++) await new Promise(r => setTimeout(r, 100));
  if (!window.spikeInfo) { $('info').textContent = 'the native bindings never arrived'; $('info').className = 'bad'; return; }
  const info = JSON.parse(await spikeInfo());
  inst = info.instance;
  $('title').textContent = 'WKWebView spike, process model: ' + info.model;
  $('info').textContent = 'model=' + info.model + '  instance=' + info.instance + '  pid=' + info.pid + '  process=' + info.process +
    '  macOS=' + info.os + '  ' + info.attached;
  $('logpath').textContent = info.log;
  plog('loaded');
  if (info.selftest) { selftest(); let beat = 0; setInterval(() => plog('heartbeat ' + (++beat) + ', frames ' + frames), 2000); }
})();
$('reveal').onclick = () => native('spikeReveal');

// Keyboard. 'release' hands the focus back to the host once a click is over; 'forward' keeps it and hands the space bar over.
const policy = () => $('policy').value;
const options = () => native('spikeOption', policy(), $('target').value);
$('policy').onchange = $('target').onchange = options; setTimeout(options, 500);
const usesFocus = (e) => e && e.closest && e.closest('select, option, button, label');
const giveBack = () => setTimeout(() => { if (!isText(document.activeElement)) native('spikeFocus', false); }, 0);
addEventListener('focusin', (e) => { if (isText(e.target)) native('spikeFocus', true); else if (!usesFocus(e.target)) native('spikeFocus', false); });
addEventListener('pointerup', (e) => { if (!isText(e.target) && !usesFocus(e.target)) giveBack(); });
addEventListener('change', (e) => { if (!isText(e.target)) giveBack(); });
addEventListener('click', (e) => { if (e.target.closest && e.target.closest('button')) giveBack(); });
const klog = (s) => { const k = $('keys'); k.textContent = (k.textContent + s + '\n').split('\n').slice(-30).join('\n'); };
addEventListener('keydown', (e) => {
  if (isText(e.target)) return;
  if (policy() === 'release') giveBack();
  klog('keydown ' + e.code + (policy() === 'forward' && e.code === 'Space' ? '  (handed to the host)' : ''));
  plog('key outside the text field: ' + e.code);
  if (policy() === 'forward' && e.code === 'Space') { e.preventDefault(); native('spikeKey', true); }
});
addEventListener('keyup', (e) => {
  if (isText(e.target)) return;
  if (policy() === 'forward' && e.code === 'Space') { e.preventDefault(); native('spikeKey', false); }
});
$('text').addEventListener('focus', () => plog('text field focused'));
$('text').addEventListener('input', () => plog('text field has ' + $('text').value.length + ' characters'));

// fetch. The key is only ever in this page's memory: no native binding receives a header or a body, and nothing logs them.
const presets = {
  'POST streamed, local server (node stream-server.mjs)': { url: 'http://127.0.0.1:8787/stream', method: 'POST', headers: 'Content-Type: application/json', body: '{"hello":"spike"}' },
  'GET drip, 10 bytes over 5 s (public, no key)': { url: 'https://httpbin.org/drip?duration=5&numbytes=10&delay=0', method: 'GET', headers: '', body: '' },
  'POST echo (public, no key; not streamed)': { url: 'https://httpbin.org/post', method: 'POST', headers: 'Content-Type: application/json', body: '{"hello":"spike"}' },
  'POST streamed, Anthropic (needs your key)': { url: 'https://api.anthropic.com/v1/messages', method: 'POST', key: 'x-api-key',
    headers: 'Content-Type: application/json\nanthropic-version: 2023-06-01\nanthropic-dangerous-direct-browser-access: true',
    body: '{"model":"claude-haiku-4-5","max_tokens":200,"stream":true,"messages":[{"role":"user","content":"Count from 1 to 10, one number per line."}]}' },
  'POST streamed, OpenAI (needs your key)': { url: 'https://api.openai.com/v1/chat/completions', method: 'POST', key: 'bearer',
    headers: 'Content-Type: application/json',
    body: '{"model":"gpt-4o-mini","stream":true,"messages":[{"role":"user","content":"Count from 1 to 10, one number per line."}]}' },
};
for (const name of Object.keys(presets)) { const o = document.createElement('option'); o.textContent = name; $('preset').appendChild(o); }
function load() { const p = presets[$('preset').value]; $('url').value = p.url; $('headers').value = p.headers; $('body').value = p.body; }
$('preset').onchange = () => { $('key').value = ''; load(); }; load();
let controller = null;
$('stop').onclick = () => controller && controller.abort();
// One streamed request. onChunk(n, bytes, ms) is told about each chunk; the result says how it ended. Nothing here logs a header.
async function streamed(url, method, headers, body, onChunk, stopAfter) {
  controller = new AbortController(); const t0 = performance.now();
  const res = await fetch(url, { method, headers, body, signal: controller.signal });
  const status = res.status, type = res.headers.get('content-type') || '';
  const reader = res.body.getReader(), dec = new TextDecoder(); let n = 0, bytes = 0, first = 0, last = 0;
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    n++; bytes += value.length; last = performance.now() - t0; if (n === 1) first = last;
    onChunk(n, value.length, Math.round(last), dec.decode(value, { stream: true }), status, type);
    if (stopAfter && n >= stopAfter) { controller.abort(); break; }
  }
  return { status, type, n, bytes, spread: Math.round(last - first) };
}
$('run').onclick = async () => {
  const p = presets[$('preset').value], out = $('out'); out.textContent = '';
  const say = (s) => { out.textContent += s + '\n'; out.scrollTop = out.scrollHeight; };
  const headers = {};
  // A key is only ever sent to the preset's own server: if the URL was edited to another origin, nothing is sent.
  if (p.key && $('key').value && new URL($('url').value, 'http://invalid.invalid').origin !== new URL(p.url).origin) {
    say('REFUSED: a key is filled in and the URL is not ' + new URL(p.url).origin + ' any more. Nothing was sent. Empty the key or restore the URL.');
    plog('fetch refused: key with another origin'); return;
  }
  for (const line of $('headers').value.split('\n')) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  if (p.key === 'x-api-key') headers['x-api-key'] = $('key').value;
  if (p.key === 'bearer') headers['Authorization'] = 'Bearer ' + $('key').value;
  const t0 = performance.now(); const at = () => '+' + Math.round(performance.now() - t0) + ' ms';
  plog('fetch started: ' + p.method + ' ' + new URL($('url').value).host);
  try {
    const r = await streamed($('url').value, p.method, headers, p.method === 'POST' ? $('body').value : undefined,
      (n, len, ms, text, status, type) => { if (n === 1) say(at() + '  status ' + status + '  ' + type);
        say(at() + '  chunk ' + n + ' (' + len + ' bytes): ' + JSON.stringify(text).slice(0, 100)); });
    say(at() + '  done: ' + r.n + ' chunks, ' + r.bytes + ' bytes, first to last chunk ' + r.spread + ' ms. Streamed if the chunks arrived spread over time.');
    plog('fetch finished: status ' + r.status + ', ' + r.n + ' chunks over ' + r.spread + ' ms');
  } catch (e) { say(at() + '  ERROR ' + e.name + ': ' + e.message); plog('fetch failed: ' + e.name); }
};

// Keychain.
for (const b of document.querySelectorAll('button[data-op]')) b.onclick = async () => {
  const r = await keychain(b.dataset.op, (s) => { const k = $('kc'); k.textContent = (k.textContent + b.dataset.op + ': ' + s + '\n').split('\n').slice(-20).join('\n'); });
  const k = $('kc'); k.textContent = (k.textContent + b.dataset.op + ': ' + r.text + '\n').split('\n').slice(-20).join('\n');
};

// Asks the native side (on a thread of its own) and waits for the answer; says so if it takes long: macOS may be showing a dialog.
async function keychain(op, note) {
  const ticket = await spikeKeychainStart(op);
  if (!ticket) return { status: -1, text: 'refused' };
  for (let i = 0; i < 1200; i++) {  // up to two minutes
    await new Promise(r => setTimeout(r, 100));
    const answer = await spikeKeychainResult(ticket);
    if (answer) return JSON.parse(answer);
    if (i === 30 && note) note('still waiting after 3 s: look for a macOS dialog (it may be behind a window)...');
  }
  return { status: -1, text: 'no answer after two minutes' };
}

// The CI's check (the plugin was started with WKSPIKE_SELFTEST=1): the same things, without a person.
async function selftest() {
  try {
    const r = await streamed('http://127.0.0.1:8787/stream', 'POST', { 'Content-Type': 'application/json', 'Authorization': 'Bearer CANARY-KEY-NOT-FOR-THE-LOG' },
      '{"hello":"spike"}', () => {}, 4);
    plog('selftest stream: status ' + r.status + ' chunks ' + r.n + ' spread ' + r.spread);
    for (const op of ['write', 'read', 'delete']) { const r = await keychain(op); plog('selftest keychain ' + op + ': ' + r.status); }
    const dp = await keychain('write-dp'); plog('selftest keychain write-dp: ' + dp.status);
    await keychain('delete-dp');
  } catch (e) { if (e.name !== 'AbortError') plog('selftest error: ' + e.name + ' ' + e.message); else plog('selftest stream: aborted after enough chunks'); }
}
</script></body></html>)HTML";

}  // namespace wkspike
