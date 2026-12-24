// The spike's page: one small HTML document, served to the webview by choc's fetchResource. Throwaway.
#pragma once

namespace wv2spike {

inline constexpr const char* kPage = R"HTML(<!doctype html>
<html><head><meta charset="utf-8"><title>WebView2 spike</title>
<style>
 body { font: 13px Segoe UI, sans-serif; margin: 8px; background: #1d2230; color: #e6e9f2; }
 h1 { font-size: 15px; margin: 0 0 6px; } fieldset { border: 1px solid #3a4258; margin: 6px 0; padding: 6px 8px; }
 legend { color: #9db4ff; } input, select, textarea, button { font: inherit; background: #10131c; color: inherit; border: 1px solid #4a5472; padding: 3px 5px; }
 input[type=text], input[type=password], textarea { width: 96%; } textarea { height: 3.4em; }
 pre { margin: 4px 0 0; max-height: 150px; overflow: auto; background: #10131c; padding: 4px; white-space: pre-wrap; }
 #info { color: #b8ffb0; } .bad { color: #ff9a9a; }
</style></head><body>
<h1 id="title">WebView2 spike</h1>
<div id="info">waiting for the native side...</div>
<fieldset><legend>1. Window: open, close, reopen, resize, two instances</legend>
 Page size now: <b id="size"></b> (CSS px). Drag the DAW window's edge: it must follow, and this must change.
 Instances in the same process show different "instance" numbers above. Frames drawn: <b id="frames">0</b> (must keep rising).
</fieldset>
<fieldset><legend>2. Keyboard</legend>
 Text field (must take every key, space included): <input type="text" id="text" placeholder="type here, with spaces">
 <div>Policy for keys outside the text field:
  <select id="policy"><option value="release">release: give the focus back to the host</option>
   <option value="forward">forward: keep the focus, post the space bar to the host</option>
   <option value="none">none: do nothing (what the webview does alone)</option></select>
  Focus goes to: <select id="target"><option value="parent">the host's embed window</option><option value="root">the host's top window</option></select></div>
 <div>Keys that reached this page outside the text field (click on the background, then press space in the DAW: with "release" nothing should show here, and the DAW should play/stop):</div>
 <pre id="keys"></pre>
</fieldset>
<fieldset><legend>3. fetch POST with a streamed answer</legend>
 <select id="preset"></select>
 <div>URL <input type="text" id="url"></div>
 <div>Headers (one per line) <textarea id="headers"></textarea></div>
 <div>Body <textarea id="body"></textarea></div>
 <div>Your key, if the preset needs one (used for this request only, never stored): <input type="password" id="key"></div>
 <button id="run">Run</button> <button id="stop">Abort</button>
 <pre id="out"></pre>
</fieldset>
<script>
const $ = (id) => document.getElementById(id);
const isText = (e) => e && (e.tagName === 'INPUT' && e.type !== 'button' || e.tagName === 'TEXTAREA');
let frames = 0; (function tick() { frames++; $('frames').textContent = frames; requestAnimationFrame(tick); })();
function size() { $('size').textContent = innerWidth + ' x ' + innerHeight; }
addEventListener('resize', size); size();

async function native(name, ...args) { return window[name] ? window[name](...args) : undefined; }
(async function boot() {
  for (let i = 0; i < 100 && !window.spikeInfo; i++) await new Promise(r => setTimeout(r, 100));
  if (!window.spikeInfo) { $('info').textContent = 'the native bindings never arrived'; $('info').className = 'bad'; return; }
  const info = JSON.parse(await spikeInfo());
  $('title').textContent = 'WebView2 spike, process model: ' + info.model;
  $('info').textContent = 'model=' + info.model + '  instance=' + info.instance + '  pid=' + info.pid + '  attached=' + info.attached +
    '  runtime=' + info.runtime + (info.override ? '  WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=' + info.override : '');
})();

// Keyboard. 'release' hands the focus back to the host once a click is over; 'forward' keeps it and posts the space bar.
const policy = () => $('policy').value;
const options = () => native('spikeOption', policy(), $('target').value);
$('policy').onchange = $('target').onchange = options; setTimeout(options, 500);
// A dropdown, a button or a label needs the page's focus while it is used (the host would close the dropdown): the focus goes back
// to the host when the control is done (a choice, a click), or at the next key that reaches the page.
const usesFocus = (e) => e && e.closest && e.closest('select, option, button, label');
const giveBack = () => setTimeout(() => { if (!isText(document.activeElement)) native('spikeFocus', false); }, 0);
addEventListener('focusin', (e) => { if (isText(e.target)) native('spikeFocus', true); else if (!usesFocus(e.target)) native('spikeFocus', false); });
addEventListener('pointerup', (e) => { if (!isText(e.target) && !usesFocus(e.target)) giveBack(); });
addEventListener('change', (e) => { if (!isText(e.target)) giveBack(); });
addEventListener('click', (e) => { if (e.target.closest && e.target.closest('button')) giveBack(); });
const log = (s) => { const k = $('keys'); k.textContent = (k.textContent + s + '\n').split('\n').slice(-30).join('\n'); };
addEventListener('keydown', (e) => {
  if (isText(e.target)) return;
  if (policy() === 'release') giveBack();  // this key reached the page; the next ones go to the host
  log('keydown ' + e.code + (policy() === 'forward' && e.code === 'Space' ? '  (posted to the host)' : ''));
  if (policy() === 'forward' && e.code === 'Space') { e.preventDefault(); native('spikeKey', 'Space', true); }
});
addEventListener('keyup', (e) => {
  if (isText(e.target)) return;
  if (policy() === 'forward' && e.code === 'Space') { e.preventDefault(); native('spikeKey', 'Space', false); }
});

// fetch. Public presets need no key; the POST that streams needs a provider's key or the local server (stream-server.mjs).
const presets = {
  'GET drip, 10 bytes over 5 s (public, no key)': { url: 'https://httpbin.org/drip?duration=5&numbytes=10&delay=0', method: 'GET', headers: '', body: '' },
  'POST echo (public, no key; not streamed)': { url: 'https://httpbin.org/post', method: 'POST', headers: 'Content-Type: application/json', body: '{"hello":"spike"}' },
  'POST streamed, local server (node stream-server.mjs)': { url: 'http://127.0.0.1:8787/stream', method: 'POST', headers: 'Content-Type: application/json', body: '{"hello":"spike"}' },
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
$('run').onclick = async () => {
  const p = presets[$('preset').value], out = $('out'); out.textContent = '';
  const say = (s) => { out.textContent += s + '\n'; out.scrollTop = out.scrollHeight; };
  const headers = {};
  for (const line of $('headers').value.split('\n')) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  if (p.key === 'x-api-key') headers['x-api-key'] = $('key').value;
  if (p.key === 'bearer') headers['Authorization'] = 'Bearer ' + $('key').value;
  controller = new AbortController(); const t0 = performance.now(); const at = () => '+' + Math.round(performance.now() - t0) + ' ms';
  try {
    const res = await fetch($('url').value, { method: p.method, headers, body: p.method === 'POST' ? $('body').value : undefined, signal: controller.signal });
    say(at() + '  status ' + res.status + '  ' + (res.headers.get('content-type') || ''));
    const reader = res.body.getReader(), dec = new TextDecoder(); let n = 0, bytes = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; n++; bytes += value.length;
      say(at() + '  chunk ' + n + ' (' + value.length + ' bytes): ' + JSON.stringify(dec.decode(value, { stream: true })).slice(0, 100)); }
    say(at() + '  done: ' + n + ' chunks, ' + bytes + ' bytes. Streamed if the chunks above arrived spread over time, not all at the end.');
  } catch (e) { say(at() + '  ERROR ' + e.name + ': ' + e.message); }
};
</script></body></html>)HTML";

}  // namespace wv2spike
