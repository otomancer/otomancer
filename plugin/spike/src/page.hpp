#pragma once
// The spike's page. Served by choc from its custom scheme, so the origin is not http(s).
static const char* kPageHtml = R"HTML(<!doctype html>
<meta charset="utf-8">
<title>Otomancer spike</title>
<style>
  body { font: 14px system-ui, sans-serif; margin: 12px; background: #1b1b22; color: #eee; }
  input, select, button, textarea { font: inherit; margin: 2px 0; }
  input[type=password], input[type=text] { width: 22em; }
  pre { background: #000; padding: 8px; min-height: 8em; white-space: pre-wrap; }
  #origin { color: #8cf; }
</style>
<h3>Otomancer: choc webview spike</h3>
<p>Origin: <span id="origin"></span> &middot; opened at <span id="t"></span></p>
<p>Keyboard test: with nothing here focused, press the space bar. The DAW should start or stop.
   Then click the text box and type: space must go to the box.</p>
<p>
  <select id="prov">
    <option value="anthropic">Anthropic (claude-haiku-5-5)</option>
    <option value="openai">OpenAI (gpt-4o-mini)</option>
  </select>
  <input id="key" type="password" placeholder="API key (never stored)">
  <button id="go">Stream a short answer</button>
</p>
<pre id="out">(waiting)</pre>
<script>
document.getElementById('origin').textContent = location.origin + '  (' + location.href + ')';
document.getElementById('t').textContent = new Date().toLocaleTimeString();
const out = document.getElementById('out');
const log = s => { out.textContent += s; };
function report(kind, detail) { try { window.spikeReport(kind, detail); } catch (e) {} }

async function stream() {
  const prov = document.getElementById('prov').value;
  const key = document.getElementById('key').value.trim();
  out.textContent = ''; const t0 = performance.now(); let chunks = 0;
  const prompt = 'Count from 1 to 15 in words, separated by commas.';
  let url, headers, body;
  if (prov === 'anthropic') {
    url = 'https://api.anthropic.com/v1/messages';
    headers = {'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01',
               'anthropic-dangerous-direct-browser-access': 'true'};
    body = {model: 'claude-haiku-5-5', max_tokens: 200, stream: true, messages: [{role: 'user', content: prompt}]};
  } else {
    url = 'https://api.openai.com/v1/chat/completions';
    headers = {'content-type': 'application/json', authorization: 'Bearer ' + key};
    body = {model: 'gpt-4o-mini', stream: true, messages: [{role: 'user', content: prompt}]};
  }
  try {
    const res = await fetch(url, {method: 'POST', headers, body: JSON.stringify(body)});
    log('HTTP ' + res.status + '\n');
    if (!res.ok || !res.body) { log(await res.text()); report('sse', 'http-' + res.status); return; }
    const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '', first = null;
    for (;;) {
      const {done, value} = await rd.read(); if (done) break;
      if (first === null) first = Math.round(performance.now() - t0);
      chunks++; buf += dec.decode(value, {stream: true});
      let i; while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i); buf = buf.slice(i + 2);
        const d = ev.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!d || d === '[DONE]') continue;
        try { const j = JSON.parse(d);
          log(j.delta?.text ?? j.choices?.[0]?.delta?.content ?? ''); } catch (e) {}
      }
    }
    const total = Math.round(performance.now() - t0);
    log('\n\n[ok] ' + chunks + ' network chunks, first after ' + first + ' ms, total ' + total + ' ms');
    report('sse', 'ok chunks=' + chunks + ' first=' + first + 'ms total=' + total + 'ms');
  } catch (e) { log('\nERROR: ' + e); report('sse', 'error ' + e); }
}
document.getElementById('go').onclick = stream;
report('loaded', location.origin);
</script>
)HTML";
