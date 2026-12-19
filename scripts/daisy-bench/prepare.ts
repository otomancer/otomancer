// Prepares the Daisy benchmark firmware's inputs from the repo's sources (opt-in, not part of `pnpm build`):
//   node scripts/daisy-bench/prepare.ts [--patch factory:<slug>] [--candidates N] [--repeats N] [--out DIR]
// 1. ranks the factory Patches by native render cost (rank.ts) unless --patch names one, and lists the top N (default 3)
//    candidates with the command for each: the native order is a proxy, so run the top candidates on the board;
// 2. writes DIR (default firmware/daisy-bench/generated): patch_blob.h (the Patch as the core's flat blob),
//    note_script.h (the fixed note script), script.resolved.txt, selection.json (the ranking), and the schema header the core needs.
// Needs build/core/llm_bench: run `pnpm test:core` (or `pnpm build:native`) first.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { definition, encodePatchJson } from '../../schema/src/index.ts';
import { root, unwrapPatch } from '../lib/render.ts';
import { DEFAULT_CANDIDATES, candidateCommands, measureNative, pickHeaviest, type Candidate } from './rank.ts';
import { formatNoteScriptHeader, formatPatchBlobHeader, formatResolvedScript, parseNoteScript } from './script.ts';

export const llmBench = join(root, 'build/core/llm_bench');
export const noteScriptPath = join(root, 'firmware/daisy-bench/note-script.txt');
export const factoryDir = join(root, 'content/factory');

export interface FactoryPatch {
  id: string;
  patch: unknown;
}

export function loadFactoryPatches(dir = factoryDir): FactoryPatch[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => {
      const json = JSON.parse(readFileSync(join(dir, f), 'utf8')) as { id?: string };
      return { id: json.id ?? `factory:${f.replace(/\.json$/, '')}`, patch: unwrapPatch(json) };
    });
}

function main(argv: string[]): number {
  const opt = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const repeats = Number(opt('--repeats') ?? 5);
  const candidates = Number(opt('--candidates') ?? DEFAULT_CANDIDATES);
  const out = opt('--out') ?? join(root, 'firmware/daisy-bench/generated');
  if (!existsSync(llmBench)) {
    console.error(`${llmBench} is missing: run "pnpm test:core" first`);
    return 2;
  }
  const script = parseNoteScript(readFileSync(noteScriptPath, 'utf8'));
  const patches = loadFactoryPatches();
  const blobs = new Map(patches.map((p) => [p.id, new Uint8Array(encodePatchJson(definition, p.patch))]));

  let chosenId = opt('--patch');
  let ranking: Candidate[] = [];
  if (chosenId) {
    if (!blobs.has(chosenId)) {
      console.error(`unknown Patch ${chosenId}; the factory has: ${[...blobs.keys()].join(', ')}`);
      return 2;
    }
  } else {
    const measured = patches.map((p) => measureNative(llmBench, p.id, blobs.get(p.id)!, script, repeats));
    const sel = pickHeaviest(measured);
    ranking = sel.ranking;
    chosenId = sel.chosen.id;
    console.log('Native cost of the 8-voice note script (median of ' + repeats + ' runs; a proxy, not a Daisy figure):');
    for (const c of sel.ranking) console.log(`  ${c.id.padEnd(32)} ${c.nsPerSample.toFixed(0).padStart(7)} ns/sample`);
    for (const w of sel.warnings) console.log(`  warn ${w}`);
    console.log(`\nThe native order is a proxy for the Cortex-M7. Build and run the top ${candidates} on the board and keep the worst result:`);
    for (const c of candidateCommands(sel.ranking, candidates)) console.log(`  ${c}`);
    console.log('(this run prepares the native rank 1)\n');
  }

  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'patch_blob.h'), formatPatchBlobHeader(blobs.get(chosenId)!, chosenId));
  writeFileSync(join(out, 'note_script.h'), formatNoteScriptHeader(script));
  writeFileSync(join(out, 'script.resolved.txt'), formatResolvedScript(script));
  writeFileSync(join(out, 'selection.json'), JSON.stringify({ chosen: chosenId, criterion: 'highest native median ns/sample, voices-8 run, among Patches reaching 8 voices', ranking }, null, 2) + '\n');
  const gen = spawnSync('node', [join(root, 'schema/src/cli.ts'), '--out', out], { encoding: 'utf8' });
  if (gen.status !== 0) {
    console.error(gen.stderr);
    return 1;
  }
  console.log(`Patch for the firmware: ${chosenId}\nwritten to ${out}`);
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
