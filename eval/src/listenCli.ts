// Blind listening, by hand (docs/testing.md, Blind listening):
//   pnpm eval:listen prepare <run dir>             the baselines, and the folder the listening page reads
//   pnpm eval:listen scores <run dir> <file>       the page's export, into the run's report
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { StreamFetch } from '../../web/src/llm/adapter.ts';
import { checkBaseUrl } from '../../web/src/providers/endpoints.ts';
import { nativeRender } from '../../scripts/lib/render.ts';
import { MIN_BASELINE_PATCHES, noVerdict } from './baseline.ts';
import { EMBED_MODEL, EMBED_URL, embeddingKey, httpEmbedder } from './embed.ts';
import type { Embedder } from './embed.ts';
import { importScores, prepareListening } from './listen.ts';
import { readJson } from './files.ts';
import { redactor } from './redact.ts';

const USAGE = `usage: pnpm eval:listen prepare <run dir> [--embed-url URL] [--embed-model ID]
       pnpm eval:listen scores <run dir> <scores.json>
  --embed-url URL     an OpenAI-compatible base URL with /embeddings (default ${EMBED_URL})
  --embed-model ID    a multilingual embedding model (default ${EMBED_MODEL})
keys: OPENAI_API_KEY for the default URL, OTOMANCER_ENDPOINT_API_KEY for any other
`;

const redact = redactor(process.env);

function options(argv: string[]) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { 'embed-url': { type: 'string' }, 'embed-model': { type: 'string' } } });
  const [command, dir, file, ...rest] = positionals;
  const ok = rest.length === 0 && dir !== undefined && ((command === 'prepare' && file === undefined) || (command === 'scores' && file !== undefined));
  if (!ok) throw new Error('prepare takes a run directory; scores takes a run directory and a file');
  // `pnpm` runs the script from the repository root; a path is relative to where the command was typed.
  const at = (path: string) => resolve(process.env.INIT_CWD ?? process.cwd(), path);
  return { command, dir: at(dir), file: file === undefined ? undefined : at(file), url: values['embed-url'] ?? EMBED_URL, model: values['embed-model'] ?? EMBED_MODEL };
}

/** Connects only when there is something to embed: with no curated factory Prompt no key is needed. */
function embedder(url: string, model: string): Embedder {
  if (checkBaseUrl(url) !== null) throw new Error('the embedding base URL must be https (or http on this computer), with no credentials, query or fragment');
  const { variable, key, required } = embeddingKey(url, process.env);
  return (texts) => {
    if (required && key === undefined) throw new Error(`set the ${variable} environment variable, or point --embed-url at a local server`);
    return httpEmbedder({ baseUrl: url, model, ...(key !== undefined ? { apiKey: key } : {}) }, fetch as unknown as StreamFetch, redact)(texts);
  };
}

let chosen: ReturnType<typeof options>;
try {
  chosen = options(process.argv.slice(2));
} catch (e) {
  process.stderr.write(`${redact((e as Error).message)}\n${USAGE}`);
  process.exit(2);
}
try {
  const { command, dir, file, url, model } = chosen;
  if (command === 'scores') {
    importScores(dir, readJson(file!));
    console.log(`scores are in ${dir}/report.md`);
  } else {
    const embed = embedder(url, model);
    if (!existsSync(nativeRender)) throw new Error(`${nativeRender} is missing: run "pnpm build:native" first`);
    const done = await prepareListening(dir, { embed, embeddingModel: model });
    if (done.candidates < MIN_BASELINE_PATCHES) console.log(noVerdict(done.candidates));
    console.log(`${done.generations} Generations, ${done.items} sounds. Open eval/listen/index.html and choose ${dir}/listen; round 2 asks for ${dir}/listen-round2.json`);
  }
} catch (e) {
  process.stderr.write(`${redact((e as Error).message)}\n`);
  process.exit(1);
}
