// Writes the C++ source that embeds the Plugin window's page in the helper's webview module. Run by the Plugin's CMake build.
// usage: node scripts/gen-plugin-ui.ts <page directory> <output.cpp>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { assetsSource, collectAssets } from './lib/pluginUi.ts';

const [dir, out] = process.argv.slice(2);
if (!dir || !out) {
  console.error('usage: node scripts/gen-plugin-ui.ts <page directory> <output.cpp>');
  process.exit(2);
}
const assets = collectAssets(dir);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, assetsSource(assets));
console.log(`${out}: ${assets.length} files`);
