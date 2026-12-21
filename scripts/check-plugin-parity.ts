// Parity render of the Plugin: every Patch the render checks cover (Init, fixtures, factory) is played through the
// Plugin's CLAP entry points (build/plugin/tests/plugin_parity) and compared with the core's own render of the same
// signal, at 48 kHz and at 192 kHz, in host blocks of several sizes. Needs `pnpm build:plugin`.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { definition, encodePatchJson } from '../schema/src/index.ts';
import { checkedPatches, root } from './lib/render.ts';

const tool = join(root, 'build/plugin/tests/plugin_parity' + (process.platform === 'win32' ? '.exe' : ''));
if (!existsSync(tool)) {
  console.error(`${tool} is missing: run "pnpm build:plugin" first`);
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), 'llm-plugin-parity-'));
let failed = 0;
try {
  for (const sampleRate of [48000, 192000]) {
    for (const { name, patch } of checkedPatches()) {
      const blob = join(dir, 'patch.bin');
      writeFileSync(blob, new Uint8Array(encodePatchJson(definition, patch)));
      const r = spawnSync(tool, ['--patch-blob', blob, '--sample-rate', String(sampleRate)], { encoding: 'utf8' });
      const ok = r.status === 0;
      if (!ok) failed++;
      const lines = r.stdout.trim().split('\n').filter(Boolean);
      console.log(`${ok ? 'ok  ' : 'FAIL'} ${name} @ ${sampleRate} Hz: ${ok ? `${lines.length} block sizes match` : lines.join('; ') + r.stderr.trim()}`);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
