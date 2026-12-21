// Writes the C++ source that embeds the Factory Patches as Plugin presets. Run by the Plugin's CMake build.
// usage: node scripts/gen-plugin-presets.ts <output.cpp>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildFactoryPresets, presetsSource } from './lib/pluginPresets.ts';
import { root } from './lib/render.ts';

const out = process.argv[2];
if (!out) {
  console.error('usage: node scripts/gen-plugin-presets.ts <output.cpp>');
  process.exit(2);
}
const presets = buildFactoryPresets(join(root, 'content/factory'));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, presetsSource(presets));
console.log(`${out}: ${presets.length} presets`);
