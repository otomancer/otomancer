import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import type { Plugin } from 'vite';

// The dev server cannot run under the production CSP: Vite injects component CSS as inline <style> elements and
// talks to its HMR websocket. Only the dev server's copy of the page is relaxed (docs/privacy.md, Site hardening);
// `vite build` and `vite preview` serve index.html with the production policy untouched.
function relaxedCspForDevServer(): Plugin {
  return {
    name: 'relaxed-csp-for-dev-server',
    apply: 'serve',
    transformIndexHtml(html) {
      return html
        .replace("default-src 'self';", "default-src 'self'; style-src 'self' 'unsafe-inline';")
        .replace('connect-src', 'connect-src ws://localhost:* ws://127.0.0.1:*');
    },
  };
}

export default defineConfig({
  plugins: [svelte(), relaxedCspForDevServer()],
  build: {
    target: 'es2023',
    // Two pages: the app, and the one OpenRouter sends the user back to (docs/privacy.md, OpenRouter connect).
    rollupOptions: { input: { main: 'index.html', openrouter: 'oauth/openrouter.html' } },
    // The preload polyfill is an inline-capable helper the CSP has no use for.
    modulePreload: { polyfill: false },
    // Keep every asset a file: the CSP has no data: source.
    assetsInlineLimit: 0,
  },
  worker: { format: 'es' },
  server: { port: 5173 },
  preview: { port: 4173, strictPort: true },
});
