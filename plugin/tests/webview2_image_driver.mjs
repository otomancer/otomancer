// The page side of plugin_webview2_image_test (docs/plugin-window.md, Images, Windows). The C++ test hosts the real WebView2 window; this
// script, run by it with node, drives the page in that webview over the DevTools protocol (the webview is started with a debugging port on
// loopback): it serves the stand-in provider, attaches an image, generates, and reads back what the page, the request and the Library hold.
//
// Evidence goes to <evidence dir>/evidence.json (and screenshots taken by the webview itself). Every step is `pass`, `fail` or `info`:
// `info` is something that was looked at and is not a requirement (paste, drops, which way the file was chosen). Exit code 1 on any `fail`.
//
// A hand-made HEIC (fixtures/tiny.heic: a 64 x 64 HEVC frame in HEIF boxes, built with ffmpeg's libx265 and a few lines of box writing) is
// there to see the page say that it cannot read a file. It was not checked with a HEIF decoder; where Windows has Microsoft's HEIF
// extensions, a real HEIC may well be read.
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []));
const { port, cdp, work, evidence, appdata, fixtures, webFixtures, webSrc } = args;
// In CI (strict) what a run could not do is a failure; on a developer's machine it is a note.
const strict = args.strict === '1';
const unlessStrict = strict ? 'fail' : 'info';
const { pasteWorksIn } = await import(pathToFileURL(join(webSrc, 'engine', 'pluginPlatform.ts')).href);
const library = join(appdata, 'Otomancer', 'Library');
mkdirSync(evidence, { recursive: true });

const steps = [];
const note = (status, name, detail = '') => {
  steps.push({ status, name, detail });
  console.log(`[image] ${status.toUpperCase()} ${name}${detail ? ': ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, fn, ms = 30000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = undefined;
    }
    await sleep(150);
  }
  return undefined;
}
const finish = (code) => {
  writeFileSync(join(evidence, 'evidence.json'), JSON.stringify({ steps }, null, 2));
  process.exit(code);
};

// ---- the stand-in provider: an OpenAI-compatible Chat Completions endpoint on loopback, with CORS for the page's origin ----
const glass = readFileSync(join(webFixtures, 'glass-rain.fixed.json'), 'utf8');
const imaged = '{"imageReading":"Red on the top half, blue below.",' + glass.slice(glass.indexOf('{') + 1);
const posts = [];
const seen = []; // every request, for what the page reaches
const chunk = (content, finish) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'stand-in-model', choices: [{ index: 0, delta: content ? { content } : {}, finish_reason: finish ?? null }] })}\n\n`;
const server = createServer((req, res) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': req.headers['access-control-request-headers'] ?? '*', 'access-control-allow-methods': 'POST, GET, OPTIONS' }; // ordinary CORS only: Ollama and LM Studio send no private-network header
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, origin: req.headers.origin, pna: req.headers['access-control-request-private-network'] });
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    if (req.method !== 'POST') return res.writeHead(404, cors).end();
    posts.push({ origin: req.headers.origin, authorization: req.headers.authorization, body });
    res.writeHead(200, { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const answer = body.includes('imageReading') ? imaged : glass;
    for (let i = 0; i < answer.length; i += 400) res.write(chunk(answer.slice(i, i + 400)));
    res.write(chunk('', 'stop'));
    res.end('data: [DONE]\n\n');
  });
});
await new Promise((r) => server.listen(Number(port), '127.0.0.1', r));
writeFileSync(join(work, 'listening'), 'yes');

// ---- DevTools protocol ----
const targets = await until('page target', async () => {
  const list = await (await fetch(`http://127.0.0.1:${cdp}/json/list`)).json();
  return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
}, 120000);
if (!targets) {
  note('fail', 'the webview offers its page over the debugging port');
  finish(1);
}
const ws = new WebSocket(targets.webSocketDebuggerUrl);
await new Promise((r, j) => ((ws.onopen = r), (ws.onerror = j)));
let nextId = 1;
const waiting = new Map();
const logged = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.method === 'Log.entryAdded') logged.push(`${msg.params.entry.level}: ${msg.params.entry.text} ${msg.params.entry.url ?? ''}`);
  if (msg.method === 'Network.loadingFailed') logged.push(`network failure: ${msg.params.errorText} blocked=${msg.params.blockedReason ?? ''} cors=${JSON.stringify(msg.params.corsErrorStatus ?? '')}`);
  if (msg.method === 'Network.requestWillBeSent' && msg.params.request.url.startsWith('http://127.0.0.1')) logged.push(`request ${msg.params.request.method} ${msg.params.request.url} ${JSON.stringify(msg.params.request.headers)}`);
  if (msg.method === 'Runtime.consoleAPICalled') logged.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (msg.id && waiting.has(msg.id)) {
    const { resolve, reject } = waiting.get(msg.id);
    waiting.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
};
const send = (method, params = {}, ms = 60000) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => waiting.delete(id) && reject(new Error(`${method} timed out`)), ms);
  });
const page = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const shot = async (name) => {
  try {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(evidence, `${name}.png`), Buffer.from(r.data, 'base64'));
  } catch (e) {
    note('info', `screenshot ${name} not taken`, String(e));
  }
};
const byId = (id) => `document.querySelector('[data-testid="${id}"]')`;
const present = (id) => page(`!!${byId(id)}`);
const click = (id) => page(`(${byId(id)}).click()`);
// A click as a mouse makes it, which counts as the user's own (a file picker opens only for that).
async function realClick(id) {
  const at = await page(`(() => { const r = (${byId(id)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', clickCount: 1 });
  send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'left', clickCount: 1 }).catch(() => {}); // may wait for a dialog
}
const mailbox = async (name, value, ms = 40000) => {
  writeFileSync(join(work, `want-${name}`), value);
  return until(name, () => existsSync(join(work, `${name}-result`)) && readFileSync(join(work, `${name}-result`), 'utf8'), ms);
};
// The pixel of a canvas of the page, at a fraction of its size.
const pixels = (selector) =>
  page(`(() => { const c = document.querySelector('${selector}'); if (!c) return null; const g = c.getContext('2d'); const px = (fx, fy) => Array.from(g.getImageData(Math.floor(c.width * fx), Math.floor(c.height * fy), 1, 1).data); return { w: c.width, h: c.height, top: px(0.5, 0.2), bottom: px(0.5, 0.8) }; })()`);
const isRedOverBlue = (p) => p && p.top[0] > 150 && p.top[2] < 90 && p.bottom[2] > 150 && p.bottom[0] < 90;

// ---- JPEG facts ----
function jpegFacts(buf) {
  const f = { jpeg: buf[0] === 0xff && buf[1] === 0xd8, width: 0, height: 0, metadata: [] };
  let i = 2;
  while (f.jpeg && i + 4 <= buf.length && buf[i] === 0xff) {
    const marker = buf[i + 1];
    if (marker === 0xda) break;
    const len = buf.readUInt16BE(i + 2);
    if ((marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))) (f.height = buf.readUInt16BE(i + 5)), (f.width = buf.readUInt16BE(i + 7));
    if (marker === 0xe2 && buf.subarray(i + 4, i + 16).toString('latin1') === 'ICC_PROFILE\0') f.icc = true; // a colour profile, not personal data
    else if ((marker >= 0xe1 && marker <= 0xef) || marker === 0xfe) f.metadata.push(marker.toString(16));
    i += 2 + len;
  }
  return f;
}
const jpegOfData = (url) => Buffer.from(url.slice(url.indexOf('base64,') + 7), 'base64');
const filesUnder = (dir) =>
  existsSync(dir) ? readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? filesUnder(join(dir, n)) : [join(dir, n)])) : [];

try {
  // ---- the page is up, in Generate mode ----
  await send('Log.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  const up = await until('app', () => present('view-generate'), 150000);
  note(up ? 'pass' : 'fail', 'the Plugin page runs in the real WebView2');
  if (!up) finish(1);
  const ua = await page('navigator.userAgent');
  note('info', 'user agent', ua);
  note(pasteWorksIn(ua) ? 'pass' : 'fail', "this WebView2's user agent is the one that turns paste on (pluginPlatform.ts)", ua);
  await click('view-generate');
  await until('composer', () => present('mode-new'));
  await click('mode-new');
  const attachable = await until('attach button', () => page(`!!${byId('image-attach')} && !${byId('image-attach')}.disabled`), 30000);
  note(attachable ? 'pass' : 'fail', 'the composer offers "Add an image"');
  note((await present('image-unsupported')) ? 'fail' : 'pass', 'the endpoint is taken as one that reads images');

  // Can the page reach the stand-in at all? (a loopback address from a page served from https://choc.localhost)
  for (const [name, init] of [
    ['a plain GET', {}],
    ['a POST with a JSON body (so a preflight)', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
  ]) {
    const r = await page(`fetch('http://127.0.0.1:${port}/v1/probe', ${JSON.stringify(init)}).then((r) => 'HTTP ' + r.status, (e) => 'failed: ' + e)`);
    note('info', `the page reaches the stand-in provider with ${name}`, r);
  }
  note('info', 'what the stand-in saw of those', seen.slice());
  posts.length = 0;

  // ---- the file picker: the real dialog if the C++ side can drive it, else the page's file input is given the file ----
  const photo = join(work, 'gps-rotated.jpg');
  await realClick('image-attach');
  const dialog = await mailbox('dialog', photo);
  let mechanism = 'native dialog';
  let attached = dialog === 'driven' && (await until('thumbnail', () => present('image-thumbnail'), 30000));
  note(dialog === 'driven' ? 'pass' : unlessStrict, "the file was chosen in Windows' own dialog", dialog ?? 'no answer');
  if (!attached) {
    mechanism = 'the file input given the file over the DevTools protocol (the dialog itself was not exercised)';
    const { result } = await send('Runtime.evaluate', { expression: byId('image-input') });
    await send('DOM.setFileInputFiles', { files: [photo], objectId: result.objectId });
    attached = await until('thumbnail', () => present('image-thumbnail'), 30000);
  }
  note(attached ? 'pass' : 'fail', 'a chosen image is attached and its thumbnail shows in the composer', mechanism);
  note((await present('image-disclosure')) ? 'pass' : 'fail', 'the disclosure shows');
  note((await present('image-error')) ? 'fail' : 'pass', 'no error for a JPEG');
  const preview = await pixels('[data-testid="image-thumbnail"] canvas');
  note(isRedOverBlue(preview) ? 'pass' : 'fail', 'the preview is upright (red above blue), the EXIF rotation applied', preview);
  await shot('image-attached');

  // ---- Generate with the image alone ----
  await click('generate');
  const made = await until('generation', () => posts.length > 0 && filesUnder(join(library, 'generations')).length > 0 && filesUnder(join(library, 'entries')).length >= posts.length, 45000);
  if (!made) {
    note('info', 'the page after a Generation that gave nothing', { turn: await page(`Array.from(document.querySelectorAll('[data-testid="turn"]')).map((t) => t.innerText).join('|').slice(0, 1500)`), nokey: await present('composer-nokey'), seen, logged: logged.slice(-25) });
    await shot('generation-failed');
  }
  note(made ? 'pass' : 'fail', 'an image alone gives Variations: Library entries and a Generation record', { posts: posts.length, entries: filesUnder(join(library, 'entries')).length });
  const sent = posts.find((p) => p.body.includes('data:image/jpeg;base64,'));
  note(sent ? 'pass' : 'fail', 'the request carries the image as a JPEG data URL');
  if (sent) {
    const facts = jpegFacts(jpegOfData(sent.body.slice(sent.body.indexOf('data:image/jpeg;base64,')).split('"')[0]));
    note(facts.jpeg && facts.width === 384 && facts.height === 768 ? 'pass' : 'fail', 'the sent copy is upright, long side 768 (384 x 768)', facts);
    note(facts.metadata.length === 0 && !sent.body.includes('Exif') ? 'pass' : 'fail', 'the sent copy has no Exif, XMP or comment segment (no GPS)', facts.metadata);
    note(sent.body.includes('imageReading') ? 'pass' : 'fail', 'the schema of an image request is used');
  }
  // the record's thumbnail
  const records = filesUnder(join(library, 'generations')).map((f) => ({ f, v: JSON.parse(readFileSync(f, 'utf8')) })).filter((r) => typeof r.v.thumbnail === 'string' && r.v.text === '');
  note(records.length > 0 ? 'pass' : 'fail', 'the Generation record has a thumbnail and an empty text', records.length);
  if (records.length > 0) {
    const t = jpegFacts(Buffer.from(records[0].v.thumbnail, 'base64'));
    note(t.jpeg && t.width === 128 && t.height === 256 && t.metadata.length === 0 ? 'pass' : 'fail', 'the thumbnail is a 128 x 256 JPEG without metadata', t);
    const needle = records[0].v.thumbnail.slice(0, 300);
    const elsewhere = filesUnder(appdata).filter((f) => f !== records[0].f && statSync(f).size < 20e6 && !f.includes('WebView2') && readFileSync(f).includes(needle));
    note(elsewhere.length === 0 ? 'pass' : 'fail', 'the thumbnail is in no other file of the Plugin folder', elsewhere);
  }
  // the thread
  await until('turn', () => present('turn-thumbnail'), 30000);
  const thread = await until('thread thumbnail', async () => {
    const p = await pixels('[data-testid="turn-thumbnail"] canvas');
    return isRedOverBlue(p) ? p : undefined;
  }, 20000);
  note(thread ? 'pass' : 'fail', 'the thread shows the thumbnail (red above blue)', thread);
  await shot('image-in-thread');

  // ---- HEIC ----
  await until('idle', async () => !(await present('cancel-generation')), 60000);
  await click('mode-new');
  const heic = join(work, 'tiny.heic');
  const { result: input } = await send('Runtime.evaluate', { expression: byId('image-input') });
  await send('DOM.setFileInputFiles', { files: [heic], objectId: input.objectId });
  const outcome = await until('heic outcome', async () => ((await present('image-error')) ? 'error' : (await present('image-thumbnail')) ? 'attached' : undefined), 30000);
  if (outcome === 'error') {
    const text = await page(`(${byId('image-error')}).textContent`);
    note('pass', 'a HEIC file this WebView2 cannot decode gives the message and attaches nothing', text);
  } else if (outcome === 'attached') {
    note('info', 'this WebView2 read the HEIC file (a HEIF decoder is installed here), so no message appeared');
  } else note('fail', 'a HEIC file ends in neither a message nor an image');
  await page(`(${byId('image-error')})?.scrollIntoView({ block: 'center' })`);
  await shot('heic');

  // ---- paste: an image on the clipboard reaches the page in this webview, and the page takes it (a listener of ours also looks) ----
  await page(`window.__paste = []; document.addEventListener('paste', (e) => { const d = e.clipboardData; window.__paste.push({ types: Array.from(d.types), files: Array.from(d.files).map((f) => ({ type: f.type, size: f.size })), text: d.getData('text/plain') }); }, true); (${byId('prompt-composer')})?.focus(); true`);
  const clip = await mailbox('clipboard', join(work, 'red-over-blue.png'), 20000);
  note(clip === 'ok' ? 'pass' : unlessStrict, 'an image was put on the Windows clipboard for the paste', clip ?? 'no answer');
  if (clip === 'ok') {
    note((await present('image-thumbnail')) ? 'fail' : 'pass', 'nothing is attached before the paste');
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers: 2, windowsVirtualKeyCode: 86, key: 'v', code: 'KeyV', commands: ['paste'] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers: 2, windowsVirtualKeyCode: 86, key: 'v', code: 'KeyV' });
    await sleep(1500);
    const seen = await page('window.__paste');
    const file = seen.find((p) => p.files.length > 0);
    note(file ? 'pass' : 'fail', 'paste: an image on the clipboard reaches the page on Ctrl+V as a PNG file', seen);
    // the page's own handler (offered in the Windows window): the image is attached, upright as the fixture is (red above blue)
    const pasted = await until('pasted thumbnail', async () => {
      const p = await pixels('[data-testid="image-thumbnail"] canvas');
      return isRedOverBlue(p) ? p : undefined;
    }, 15000);
    note(pasted ? 'pass' : 'fail', 'a pasted image is attached by the page, with its thumbnail (red above blue)', pasted);
    await page(`(${byId('image-thumbnail')})?.scrollIntoView()`);
    await shot('image-pasted');
  }

  // nothing attached from here on: whatever a drop leaves would be a drop's
  if (await present('image-remove')) await click('image-remove');
  note((await present('image-thumbnail')) ? 'fail' : 'pass', 'Remove clears the pasted image');

  // ---- drop: the page cancels every drop (a drop that is not cancelled makes a webview navigate to the file) ----
  const before = await page('location.href');
  await page(`window.__drops = []; for (const t of ['dragover', 'drop']) window.addEventListener(t, (e) => window.__drops.push({ t, files: e.dataTransfer ? e.dataTransfer.files.length : -1, types: e.dataTransfer ? Array.from(e.dataTransfer.types) : [], prevented: e.defaultPrevented }), false); true`);
  const at = { x: 300, y: 300 };
  const data = { items: [], files: [photo], dragOperationsMask: 1 };
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop']) await send('Input.dispatchDragEvent', { type, ...at, data });
    await sleep(1500);
    const drops = await page('window.__drops');
    const after = await page('location.href');
    note('info', 'what the page saw of the synthetic drag (over the DevTools protocol, not an operating system drag from Explorer or a DAW)', { drops, hrefBefore: before, hrefAfter: after });
    note(drops.some((d) => d.t === 'dragover' && d.prevented) ? 'pass' : unlessStrict, 'a synthetic dragover over the page reaches it and is cancelled (defaultPrevented); a drop event never arrived, so a cancelled drop is not claimed');
    note(after === before && (await present('view-generate')) ? 'pass' : 'fail', 'after the synthetic drag the webview is still the app');
    note((await present('image-thumbnail')) ? 'fail' : 'pass', 'nothing is attached by the synthetic drag (drops are not offered)');
  } catch (e) {
    note(unlessStrict, 'the synthetic drag could not be dispatched', String(e));
  }
} catch (e) {
  note('fail', 'the driver itself', String(e?.stack ?? e));
}
const failed = steps.filter((s) => s.status === 'fail').length;
console.log(`[image] ${steps.length} steps, ${failed} failed`);
finish(failed ? 1 : 0);
