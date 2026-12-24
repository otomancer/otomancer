import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pasteWorksIn } from '../src/engine/pluginPlatform.ts';

// The Plugin's window offers paste only where it was run in the real webview and worked (docs/plugin-window.md, Images): WebView2 on
// Windows, whose user agent is Edge's; WebKitGTK (Linux) never read the image on the clipboard.
const edgeWebView2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const webKitGtk = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const wkWebView = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

test('paste is offered in WebView2 on Windows, and nowhere else the Plugin runs', () => {
  assert.equal(pasteWorksIn(edgeWebView2), true);
  assert.equal(pasteWorksIn(webKitGtk), false);
  assert.equal(pasteWorksIn(wkWebView), false);
  assert.equal(pasteWorksIn(''), false);
});
