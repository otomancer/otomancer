// The CLI as the maintainer runs it, against a local OpenAI-compatible server: real `fetch`, no network beyond this
// computer, no real key.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answer, patchFor } from './support/provider.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const KEY = 'endpoint-test-SENTINEL-42';

function cli(args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, ...env } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (status) => resolve({ status, output }));
  });
}

test('a run against a custom endpoint: key from the environment, the preset named and never the URL', async () => {
  const seen: (string | undefined)[] = [];
  const server = createServer((request, response) => {
    seen.push(request.headers.authorization);
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const events = [{ choices: [{ delta: { content: answer(patchFor(1), 'fixed') } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }];
      response.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const out = mkdtempSync(join(tmpdir(), 'llm-eval-cli-'));
  try {
    const args = ['--provider', 'custom', '--base-url', url, '--model', 'local-model', '--only', 'lang-it-1', '--no-noise-floor', '--price', '1,0.1,2', '--out', out];
    const r = await cli(args, { LLM_SYNTH_ENDPOINT_API_KEY: KEY });
    assert.equal(r.status, 0, r.output);
    assert.deepEqual(seen, Array(4).fill(`Bearer ${KEY}`));
    const [dir] = readdirSync(out);
    assert.match(r.output, new RegExp(dir!));
    const read = (f: string) => readFileSync(join(out, dir!, f), 'utf8');
    assert.equal(JSON.parse(read('run.json')).identity.provider, 'custom');
    for (const f of ['run.json', 'records.json', 'report.md', 'results.json', 'metrics.json']) {
      assert.ok(!read(f).includes(url) && !read(f).includes(KEY), f);
    }
    assert.ok(!r.output.includes(KEY));
  } finally {
    server.close();
    rmSync(out, { recursive: true, force: true });
  }
});

test('--factory-batch runs the batch Prompts as run 0, with no noise-floor repeat', async () => {
  let calls = 0;
  const server = createServer((request, response) => {
    calls++;
    request.resume();
    request.on('end', () => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const events = [{ choices: [{ delta: { content: answer(patchFor(1), 'fixed') } }] }, { choices: [{ delta: {}, finish_reason: 'stop' }] }];
      response.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  const out = mkdtempSync(join(tmpdir(), 'llm-eval-cli-'));
  try {
    const r = await cli(['--provider', 'custom', '--base-url', url, '--model', 'local-model', '--factory-batch', '--only', 'slot-02', '--out', out], { LLM_SYNTH_ENDPOINT_API_KEY: KEY });
    assert.equal(r.status, 0, r.output);
    assert.equal(calls, 4);
    const [dir] = readdirSync(out);
    assert.match(dir!, /_run0$/);
    assert.equal(JSON.parse(readFileSync(join(out, dir!, 'run.json'), 'utf8')).batch, 'factory');
  } finally {
    server.close();
    rmSync(out, { recursive: true, force: true });
  }
});

test('usage errors exit 2: no model for an endpoint, a bad price, an unknown option, a key on the command line', async () => {
  for (const args of [['--provider', 'custom'], ['--price', '1,2'], ['--bogus'], ['--api-key', 'x'], ['--effort', 'max']]) {
    const r = await cli(args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.output}`);
    assert.match(r.output, /usage:/);
  }
  const missing = await cli(['--provider', 'anthropic']);
  assert.equal(missing.status, 1);
  assert.match(missing.output, /ANTHROPIC_API_KEY/);
});

test('an error the CLI prints has every key in the environment redacted, short ones included', async () => {
  for (const key of [KEY, 'q7#']) {
    // A key pasted where a value was expected: the argument parser and the run both quote what they were given.
    for (const args of [[key], ['--provider', key, '--model', 'm'], ['--provider', 'openai', '--only', key]]) {
      const r = await cli(args, { OPENAI_API_KEY: key });
      assert.notEqual(r.status, 0);
      assert.ok(!r.output.includes(key), `${args.join(' ')}: ${r.output}`);
      assert.match(r.output, /\[redacted\]/);
    }
  }
});
