// The embedding is evaluation-only (docs/testing.md, Baselines): the app must not be able to reach it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('../../web/', import.meta.url));

test('no app source imports the harness, and the app has no dependency on it', () => {
  const sources = readdirSync(`${WEB}src`, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(ts|js|svelte)$/.test(f));
  assert.ok(sources.length > 20);
  for (const f of sources) assert.doesNotMatch(readFileSync(`${WEB}src/${f}`, 'utf8'), /(?:from|import\()\s*['"][^'"]*(?:\beval\/|@llm-synth\/eval)|\/embeddings\b/, f);
  assert.ok(!readFileSync(`${WEB}package.json`, 'utf8').includes('@llm-synth/eval'));
});
