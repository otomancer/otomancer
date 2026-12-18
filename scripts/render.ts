// Renders a Patch (JSON) offline with the native core, reports loudness and render checks, optionally writes a WAV.
//   node scripts/render.ts <patch.json | init> [--script FILE] [--sample-rate HZ] [--seed N] [--out FILE.wav]
//                          [--write-script FILE] [--check] [--expect-lufs X --tolerance LU]
// Every option is passed on to build/core/llm_render (run it without arguments for its usage). The report is JSON
// on stdout; the exit code is 1 when --check fails.
import { readFileSync } from 'node:fs';
import { definition, initPatch } from '../schema/src/index.ts';
import { runNative } from './lib/render.ts';

const [source, ...rest] = process.argv.slice(2);
if (!source) {
  console.error('usage: node scripts/render.ts <patch.json | init> [llm_render options]');
  process.exit(2);
}
const json = source === 'init' ? initPatch(definition) : (JSON.parse(readFileSync(source, 'utf8')) as { patch?: unknown });
const patch = source === 'init' ? json : ((json as { patch?: unknown }).patch ?? json);
const result = runNative(patch, rest);
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exit(result.status);
