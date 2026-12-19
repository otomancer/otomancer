// The listening commands as the maintainer runs them, and the embedding against a local server: real `fetch`, no real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFactory } from '../../web/src/factory/factory.ts';
import { MIN_BASELINE_PATCHES, curated } from '../src/baseline.ts';
import { embeddingKey, httpEmbedder } from '../src/embed.ts';
import type { ListenManifest } from '../src/listening.ts';
import { fixtureRun } from './support/listening.ts';

const CLI = fileURLToPath(new URL('../src/listenCli.ts', import.meta.url));

function cli(args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, ...env } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (status) => resolve({ status, output }));
  });
}

test('the embedder posts the texts to /embeddings and returns the vectors in text order; a failure is reported', async () => {
  const sent: { url: string; authorization: string | undefined; body: unknown }[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (d) => (body += d));
    request.on('end', () => {
      sent.push({ url: request.url!, authorization: request.headers.authorization, body: JSON.parse(body) });
      if (request.url !== '/v1/embeddings') return void response.writeHead(404).end('no such route');
      response.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const vectors = await httpEmbedder({ baseUrl: `${url}/v1/`, model: 'some-embedding', apiKey: 'k-123' }, fetch as never)(['first', 'second']);
    assert.deepEqual(vectors, [[1, 0], [0, 1]]);
    assert.deepEqual(sent, [{ url: '/v1/embeddings', authorization: 'Bearer k-123', body: { model: 'some-embedding', input: ['first', 'second'] } }]);
    await assert.rejects(httpEmbedder({ baseUrl: url, model: 'm' }, fetch as never)(['x']), /status 404/);
  } finally {
    server.close();
  }
});

/** `/embeddings` on this computer: any vector will do, the command is what is under test. */
async function embeddings() {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (d) => (body += d));
    request.on('end', () => response.end(JSON.stringify({ data: (JSON.parse(body) as { input: string[] }).input.map((_, index) => ({ index, embedding: [1, index] })) })));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, close: () => server.close() };
}

test('the endpoint key never goes to OpenAI, however its URL is spelled; the OpenAI key goes nowhere else', () => {
  const env = { OPENAI_API_KEY: 'openai-key', LLM_SYNTH_ENDPOINT_API_KEY: 'endpoint-key' };
  for (const url of ['https://api.openai.com/v1', 'https://api.openai.com/v1/', 'HTTPS://API.OpenAI.com:443/v1', 'https://api.openai.com./v1//', 'https://api.openai.com/V1', 'https://api.openai.com']) {
    assert.deepEqual(embeddingKey(url, env), { variable: 'OPENAI_API_KEY', key: 'openai-key', required: true }, url);
  }
  for (const url of ['http://127.0.0.1:11434/v1', 'https://api.openai.com.example.org/v1', 'https://example.org/api.openai.com/v1']) {
    assert.deepEqual(embeddingKey(url, env), { variable: 'LLM_SYNTH_ENDPOINT_API_KEY', key: 'endpoint-key', required: false }, url);
  }
});

test('a failed embedding call reports no part of a key, wherever the body is cut', async () => {
  const key = 'sk-SENTINEL-abcdefghij';
  // The key straddles the 500-character limit of the message.
  const fetchFn = async () => ({ status: 401, headers: { get: () => null }, body: null, text: async () => `${'x'.repeat(490)}${key} rejected` });
  await assert.rejects(httpEmbedder({ baseUrl: 'https://example.org/v1', model: 'm', apiKey: key }, fetchFn)(['x']), (e: Error) => {
    assert.doesNotMatch(e.message, /sk-SENT/);
    assert.match(e.message, /status 401: x+\[redacted/);
    return true;
  });
});

test('prepare then scores, with the bundled factory set and no key; too few curated Prompts are said to be', async () => {
  const run = await fixtureRun();
  const server = await embeddings();
  try {
    const prepared = await cli(['prepare', run.dir, '--embed-url', server.url]);
    assert.equal(prepared.status, 0, prepared.output);
    // Whatever the bundled set holds: only Init today, 24 curated Prompts once the factory batch lands.
    const count = curated(loadFactory()).length;
    const said = new RegExp(`no baseline verdict: ${count} factory Patch(es)? with a curated Prompt, ${MIN_BASELINE_PATCHES} needed`);
    if (count < MIN_BASELINE_PATCHES) assert.match(prepared.output, said);
    else assert.doesNotMatch(prepared.output, /no baseline verdict/);
    assert.ok(readdirSync(join(run.dir, 'listen')).includes('listen.json'));

    const manifest = run.read<ListenManifest>('listen/listen.json');
    const file = join(run.dir, 'from-the-page.json');
    writeFileSync(file, JSON.stringify({ scoresFormat: 1, session: manifest.session, ratings: { [manifest.generations[0]!.items[0]!.key]: { fit: 3, usable: true } }, distinct: {} }));
    const imported = await cli(['scores', run.dir, file]);
    assert.equal(imported.status, 0, imported.output);
    assert.ok(existsSync(join(run.dir, 'listening.json')));
    assert.match(readFileSync(join(run.dir, 'report.md'), 'utf8'), /## Blind listening\n\n1 of \d+ items scored/);
  } finally {
    server.close();
    run.drop();
  }
});

test('usage errors exit 2; a base URL that is not safe is refused without printing a key', async () => {
  for (const args of [[], ['prepare'], ['scores', 'x'], ['publish', 'x'], ['prepare', 'x', '--bogus']]) {
    const r = await cli(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.output}`);
    assert.match(r.output, /usage:/);
  }
  const r = await cli(['prepare', 'nowhere', '--embed-url', 'http://example.com/v1'], { LLM_SYNTH_ENDPOINT_API_KEY: 'endpoint-SENTINEL' });
  assert.equal(r.status, 1);
  assert.match(r.output, /base URL/);
  assert.ok(!r.output.includes('SENTINEL'));
});
