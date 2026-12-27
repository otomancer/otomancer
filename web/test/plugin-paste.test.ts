import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pasteWorksIn } from '../src/engine/pluginPlatform.ts';

// The Plugin's window offers paste only where it was run in the real webview and worked (docs/plugin-window.md, Images): WebView2 on
// Windows, whose user agent is Edge's, and WKWebView on macOS, whose user agent is the system's own (no `Version/` or `Safari/`: the
// helper sets no application name); WebKitGTK (Linux) never read the image on the clipboard.
const edgeWebView2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const webKitGtk = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const firefoxOnMac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0';
const wkWebView = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

test('paste is offered in WebView2 on Windows and in WKWebView on macOS, and not in WebKitGTK', () => {
  assert.equal(pasteWorksIn(edgeWebView2), true);
  assert.equal(pasteWorksIn(wkWebView), true);
  assert.equal(pasteWorksIn(webKitGtk), false);
  assert.equal(pasteWorksIn(firefoxOnMac), false);
  assert.equal(pasteWorksIn(''), false);
});
