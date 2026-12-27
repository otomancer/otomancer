// What the Plugin's webview can do on each platform, as run in the real webview (docs/plugin-window.md, Images).

/**
 * Whether an image on the clipboard reaches the page on Ctrl+V or Cmd+V: it does in WebView2 (Windows, Edge's user agent) and in WKWebView
 * (macOS, the system's user agent: `Macintosh` and `AppleWebKit`, with no `Safari/` since the helper sets no application name), and did not
 * in WebKitGTK (`X11`, `Version/` and `Safari/`).
 */
export function pasteWorksIn(userAgent: string): boolean {
  const windows = /\bWindows\b/.test(userAgent) && /\bEdg\//.test(userAgent);
  const macos = /\(Macintosh;/.test(userAgent) && /\bAppleWebKit\//.test(userAgent) && !/\bGecko\/\d/.test(userAgent);
  return windows || macos;
}
