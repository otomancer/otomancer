// What the Plugin's webview can do on each platform, as run in the real webview (docs/plugin-window.md, Images).

/** Whether an image on the clipboard reaches the page on Ctrl+V: it does in WebView2 (Windows, Edge's user agent), and did not in WebKitGTK. */
export function pasteWorksIn(userAgent: string): boolean {
  return /\bWindows\b/.test(userAgent) && /\bEdg\//.test(userAgent);
}
