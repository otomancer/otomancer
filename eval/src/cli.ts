// The evaluation harness, by hand (docs/testing.md, Generation evaluation):
//   pnpm eval --provider openai [--model ID] [options]
// API keys come from the environment only. It costs money: a full run is 48 Prompts x (4 Variations + 1 repeat).
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import type { StreamFetch } from '../../web/src/llm/adapter.ts';
import { DEFAULT_MODEL, isProvider } from '../../web/src/providers/models.ts';
import { nativeRender, wasmPath } from '../../scripts/lib/render.ts';
import { redactor } from './redact.ts';
import { runEvaluation } from './run.ts';
import type { RunOptions } from './run.ts';

const USAGE = `usage: pnpm eval --provider <name> [options]
  --provider NAME       anthropic | openai | gemini | openrouter | ollama | llamacpp | lmstudio | custom
  --model ID            required for an OpenAI-compatible provider; otherwise the app's default model
  --effort LEVEL        low (default) | medium | high
  --base-url URL        ollama, llamacpp, lmstudio, custom only
  --unconstrained       force the provider's unconstrained JSON mode on every call
  --price IN,CACHED,OUT USD per million tokens, for the cost estimate
  --factory-batch       run 0: the 20 factory-batch Prompts (content/factory-set.json), 4 Variations each, no noise floor
  --only ID,ID          only these Prompts (a partial run, judged against no bar)
  --no-noise-floor      skip the repeat of Variation 1
  --out DIR             where the run directory is made (default: eval/runs)
keys: ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, OPENROUTER_API_KEY, OTOMANCER_ENDPOINT_API_KEY
`;

const EFFORTS = ['low', 'medium', 'high'] as const;

function options(argv: string[]): RunOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      provider: { type: 'string' },
      model: { type: 'string' },
      effort: { type: 'string', default: 'low' },
      'base-url': { type: 'string' },
      unconstrained: { type: 'boolean', default: false },
      price: { type: 'string' },
      only: { type: 'string' },
      'factory-batch': { type: 'boolean', default: false },
      'no-noise-floor': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const { provider } = values;
  if (!provider) throw new Error('--provider is required');
  const model = values.model ?? (isProvider(provider) ? DEFAULT_MODEL[provider] : undefined);
  if (!model) throw new Error('--model is required for this provider');
  const effort = EFFORTS.find((e) => e === values.effort);
  if (!effort) throw new Error('--effort is low, medium or high');
  let price: RunOptions['price'];
  if (values.price !== undefined) {
    const [input, cachedInput, output, ...rest] = values.price.split(',').map((x) => (x.trim() === '' ? NaN : Number(x)));
    if (rest.length > 0 || [input, cachedInput, output].some((n) => n === undefined || !(n >= 0))) throw new Error('--price takes three numbers: input,cached,output');
    price = { input: input!, cachedInput: cachedInput!, output: output! };
  }
  return {
    provider,
    model,
    effort,
    ...(values['base-url'] !== undefined ? { baseUrl: values['base-url'] } : {}),
    unconstrained: values.unconstrained,
    ...(price ? { price } : {}),
    ...(values.only !== undefined ? { only: values.only.split(',') } : {}),
    ...(values['factory-batch'] ? { batch: 'factory' as const } : {}),
    noiseFloor: !values['no-noise-floor'],
    runsDir: values.out ?? fileURLToPath(new URL('../runs', import.meta.url)),
  };
}

// Every error is cleared of the keys before it is printed: a parser quotes the argument it could not take.
const redact = redactor(process.env);

let chosen: RunOptions;
try {
  chosen = options(process.argv.slice(2));
} catch (e) {
  // The usage text is ours and stays as it is.
  process.stderr.write(`${redact((e as Error).message)}\n${USAGE}`);
  process.exit(2);
}
try {
  // Before any paid call.
  if (!existsSync(nativeRender)) throw new Error(`${nativeRender} is missing: run "pnpm build:native" first`);
  if (!existsSync(wasmPath)) throw new Error(`${wasmPath} is missing: run "pnpm build:wasm" first`);
  const { dir } = await runEvaluation(chosen, { fetchFn: fetch as unknown as StreamFetch, env: process.env, log: (line) => console.log(line) });
  console.log(`run written to ${dir}`);
} catch (e) {
  process.stderr.write(`${redact((e as Error).message)}\n`);
  process.exit(1);
}
