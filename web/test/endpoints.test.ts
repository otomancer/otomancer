import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PRESETS, checkBaseUrl, isLoopback, newEndpoint, endpointName, keyIdOf, recipientOf, sameOrigin, sanitizeEndpoints } from '../src/providers/endpoints.ts';

test('the presets carry the documented base URLs; only OpenRouter needs a key', () => {
  assert.deepEqual(
    Object.entries(PRESETS).map(([id, p]) => [id, p.baseUrl, p.keyRequired]),
    [
      ['openrouter', 'https://openrouter.ai/api/v1', true],
      ['ollama', 'http://localhost:11434/v1', false],
      ['llamacpp', 'http://localhost:9931/v1', false],
      ['lmstudio', 'http://localhost:1234/v1', false],
      ['custom', '', false],
    ],
  );
});

test('plain HTTP is accepted for localhost and 127.0.0.1 only; HTTPS for any host; no credentials, query or fragment', () => {
  for (const url of ['http://localhost:11434/v1', 'http://127.0.0.1:8080/v1', 'https://llm.example.com/v1', 'https://192.168.1.4/v1']) assert.equal(checkBaseUrl(url), null, url);
  for (const url of ['http://192.168.1.4:11434/v1', 'http://llm.local/v1', 'http://localhost.example.com/v1', 'http://[::1]:8080/v1']) assert.equal(checkBaseUrl(url), 'insecure', url);
  for (const url of ['', 'localhost:11434', 'ftp://localhost/v1', 'nonsense']) assert.equal(checkBaseUrl(url), 'invalid', url);
  for (const url of ['https://user:pw@host/v1', 'https://host/v1?key=sk', 'https://host/v1#x']) assert.equal(checkBaseUrl(url), 'extras', url);
});

test('loopback is told by the host, whatever the scheme', () => {
  assert.deepEqual(['http://localhost/v1', 'https://127.0.0.1:1/v1', 'https://openrouter.ai', 'http://localhost.evil.com'].map(isLoopback), [true, true, false, false]);
});

test('a new endpoint takes its preset name and URL, under an id of its own', () => {
  assert.deepEqual(newEndpoint('ollama', 'abc'), { id: 'endpoint:abc', preset: 'ollama', name: 'Ollama', baseUrl: 'http://localhost:11434/v1' });
});

test('a changed URL keeps the key only on the same origin', () => {
  assert.equal(sameOrigin('https://a.example/v1', 'https://a.example/api/v2'), true);
  assert.equal(sameOrigin('https://a.example/v1', 'https://b.example/v1'), false);
  assert.equal(sameOrigin('https://a.example/v1', 'http://localhost/v1'), false);
});

test('stored endpoints are sanitized: unknown presets, bad URLs, foreign ids and repeats are dropped', () => {
  const good = { id: 'endpoint:1', preset: 'custom', name: 'Mine', baseUrl: 'https://a.example/v1' };
  assert.deepEqual(
    sanitizeEndpoints([good, good, { ...good, id: 'openai' }, { ...good, id: 'endpoint:2', preset: 'x' }, { ...good, id: 'endpoint:3', baseUrl: 'http://10.0.0.1' }, null, { ...good, id: 'endpoint:4', apiKey: 'sk' }]),
    [good, { ...good, id: 'endpoint:4' }],
  );
  assert.deepEqual(sanitizeEndpoints('x'), []);
});

test('a key is filed under the endpoint and its origin', () => {
  const e = newEndpoint('ollama', '1');
  assert.equal(keyIdOf(e), 'endpoint:1@http://localhost:11434');
  assert.notEqual(keyIdOf({ ...e, baseUrl: 'https://a.example/v1' }), keyIdOf(e));
});

test('the disclosure names OpenRouter only for its own origin, whatever the preset; otherwise the host', () => {
  const e = newEndpoint('openrouter', '1');
  assert.equal(recipientOf(e), 'OpenRouter');
  assert.equal(recipientOf({ ...e, baseUrl: 'https://proxy.example:8443/v1' }), 'proxy.example:8443');
  assert.equal(recipientOf({ ...newEndpoint('custom', '2'), baseUrl: 'https://openrouter.ai/api/v1' }), 'OpenRouter');
});

test('an endpoint is shown by its name, else its preset, else the word for Custom', () => {
  const e = newEndpoint('custom', '1');
  assert.deepEqual([endpointName({ ...e, name: 'Mine' }, 'Custom'), endpointName(newEndpoint('ollama', '2'), 'Custom'), endpointName(e, 'Custom')], ['Mine', 'Ollama', 'Custom']);
});
