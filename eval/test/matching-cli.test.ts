// The matching commands as the maintainer types them: a real process, no real key, nothing paid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/matchingCli.ts', import.meta.url));

function cli(args: string[], env: Record<string, string> = {}): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH, ...env } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (status) => resolve({ status, output }));
  });
}

test('a wrong command line says what is wrong and shows the usage, and exits 2', async () => {
  for (const args of [[], ['run'], ['run', '--provider', 'openai', '--effort', 'max'], ['prepare'], ['scores', 'dir']]) {
    const r = await cli(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.output, /usage: pnpm eval:match run/);
  }
});

test('a run with no key stops before any image is prepared or any call is made, and leaves nothing behind', async () => {
  const out = mkdtempSync(join(tmpdir(), 'llm-match-cli-'));
  try {
    const r = await cli(['run', '--provider', 'openai', '--out', out], {});
    assert.equal(r.status, 1);
    assert.match(r.output, /set the OPENAI_API_KEY environment variable|is missing: run/);
    assert.deepEqual(readdirSync(out), []);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
