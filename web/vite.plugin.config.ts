import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

// The Plugin's window: one page, with relative URLs (the helper process serves it from its own scheme), no public folder
// (no `.wasm`: the instance renders the sound). The output is embedded in the Plugin by the Plugin's build.
export default defineConfig({
  plugins: [svelte()],
  base: './',
  publicDir: false,
  build: {
    target: 'es2023',
    outDir: 'dist-plugin',
    emptyOutDir: true,
    rollupOptions: { input: { plugin: 'plugin.html' } },
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
});
