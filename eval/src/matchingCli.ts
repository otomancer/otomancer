// The blind matching test, by hand (docs/testing.md, Blind matching test):
//   pnpm eval:match run --provider openai [options]    12 images, 2 Variations each, from the image alone (costs money)
//   pnpm eval:match prepare <run dir>                  the sounds and images for the listening page
//   pnpm eval:match scores <run dir> <file>            the page's export, into the run's report
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { StreamFetch } from '../../web/src/llm/adapter.ts';
import { DEFAULT_MODEL, isProvider } from '../../web/src/providers/models.ts';
import { nativeRender, wasmPath } from '../../scripts/lib/render.ts';
import { readJson } from './files.ts';
import { runMatching } from './matching.ts';
import type { MatchingOptions } from './matching.ts';
import { importMatchingScores, prepareMatchingListening } from './matchingListen.ts';
import { lazyChromiumPreparer } from './prepareImage.ts';
import { redactor } from './redact.ts';

const USAGE = `usage: pnpm eval:match run --provider <name> [options]
       pnpm eval:match prepare <run dir>
       pnpm eval:match scores <run dir> <scores.json>
  --provider NAME       anthropic | openai | gemini | openrouter | ollama | llamacpp | lmstudio | custom
  --model ID            required for an OpenAI-compatible provider; otherwise the app's default model
  --effort LEVEL        low (default) | medium | high
  --base-url URL        ollama, llamacpp, lmstudio, custom only
  --price IN,CACHED,OUT USD per million tokens, for the cost estimate
  --only ID,ID          only these images (a partial run, judged against no bar)
  --out DIR             where the run directory is made (default: eval/runs)
keys: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, OTOMANCER_ENDPOINT_API_KEY
`;

const EFFORTS = ['low', 'medium', 'high'] as const;
// `pnpm` runs the script from the repository root; a path is relative to where the command was typed.
const at = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);

type Chosen = { command: 'run'; run: MatchingOptions } | { command: 'prepare'; dir: string } | { command: 'scores'; dir: string; file: string };

function options(argv: string[]): Chosen {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { provider: { type: 'string' }, model: { type: 'string' }, effort: { type: 'string', default: 'low' }, 'base-url': { type: 'string' }, price: { type: 'string' }, only: { type: 'string' }, out: { type: 'string' } },
  });
  const [command, dir, file, ...rest] = positionals;
  if (command === 'prepare' && dir !== undefined && file === undefined && rest.length === 0) return { command, dir: at(dir) };
  if (command === 'scores' && dir !== undefined && file !== undefined && rest.length === 0) return { command, dir: at(dir), file: at(file) };
  if (command !== 'run' || dir !== undefined) throw new Error('commands: run, prepare <run dir>, scores <run dir> <file>');
  const { provider } = values;
  if (!provider) throw new Error('--provider is required');
  const model = values.model ?? (isProvider(provider) ? DEFAULT_MODEL[provider] : undefined);
  if (!model) throw new Error('--model is required for this provider');
  const effort = EFFORTS.find((e) => e === values.effort);
  if (!effort) throw new Error('--effort is low, medium or high');
  let price: MatchingOptions['price'];
  if (values.price !== undefined) {
    const [input, cachedInput, output, ...more] = values.price.split(',').map((x) => (x.trim() === '' ? NaN : Number(x)));
    if (more.length > 0 || [input, cachedInput, output].some((n) => n === undefined || !(n >= 0))) throw new Error('--price takes three numbers: input,cached,output');
    price = { input: input!, cachedInput: cachedInput!, output: output! };
  }
  return {
    command: 'run',
    run: {
      provider,
      model,
      effort,
      ...(values['base-url'] !== undefined ? { baseUrl: values['base-url'] } : {}),
      ...(price ? { price } : {}),
      ...(values.only !== undefined ? { only: values.only.split(',') } : {}),
      runsDir: values.out ? at(values.out) : fileURLToPath(new URL('../runs', import.meta.url)),
    },
  };
}

const redact = redactor(process.env);
let chosen: Chosen;
try {
  chosen = options(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${redact((e as Error).message)}\n${USAGE}`);
  process.exit(2);
}
try {
  if (chosen.command === 'scores') {
    importMatchingScores(chosen.dir, readJson(chosen.file));
    console.log(`the score is in ${chosen.dir}/report.md`);
  } else if (chosen.command === 'prepare') {
    const { trials } = prepareMatchingListening(chosen.dir);
    console.log(`${trials} sounds. Open eval/listen/index.html and choose ${chosen.dir}/listen`);
  } else {
    // Before any paid call.
    if (!existsSync(nativeRender)) throw new Error(`${nativeRender} is missing: run "pnpm build:native" first`);
    if (!existsSync(wasmPath)) throw new Error(`${wasmPath} is missing: run "pnpm build:wasm" first`);
    const preparer = lazyChromiumPreparer();
    try {
      const { dir } = await runMatching(chosen.run, { fetchFn: fetch as unknown as StreamFetch, env: process.env, preparer, log: (line) => console.log(line) });
      console.log(`run written to ${dir}`);
    } finally {
      await preparer.close();
    }
  }
} catch (e) {
  process.stderr.write(`${redact((e as Error).message)}\n`);
  process.exit(1);
}
