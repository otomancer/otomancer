// The Plugin window's page, embedded in the helper process at build time (docs/plugin-window.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetsSource, collectAssets } from '../lib/pluginUi.ts';

function site() {
  const dir = mkdtempSync(join(tmpdir(), 'otomancer-ui-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'plugin.html'), '<!doctype html><title>x</title>');
  writeFileSync(join(dir, 'assets', 'plugin-1.js'), 'export {}');
  writeFileSync(join(dir, 'assets', 'plugin-1.css'), 'a{}');
  return dir;
}

test('every file of the page is collected under its URL path, with its type, and "/" is the page', () => {
  const dir = site();
  try {
    const found = collectAssets(dir).map((a) => [a.path, a.mime, a.bytes.length]);
    assert.deepEqual(found, [
      ['/', 'text/html', 31],
      ['/assets/plugin-1.css', 'text/css', 3],
      ['/assets/plugin-1.js', 'text/javascript', 9],
      ['/plugin.html', 'text/html', 31],
    ]);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('a page with no plugin.html, or a file of a type the helper cannot serve, is refused', () => {
  const dir = mkdtempSync(join(tmpdir(), 'otomancer-ui-'));
  try {
    assert.throws(() => collectAssets(dir), /plugin\.html/);
    writeFileSync(join(dir, 'plugin.html'), '<p>');
    writeFileSync(join(dir, 'x.bin'), 'x');
    assert.throws(() => collectAssets(dir), /x\.bin/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the C++ source holds each file byte for byte and a lookup by path', () => {
  const dir = site();
  try {
    const source = assetsSource(collectAssets(dir));
    assert.match(source, /uiAsset\(/);
    assert.match(source, /"\/assets\/plugin-1\.js"/);
    assert.match(source, /"text\/javascript"/);
    // 'export {}' is 0x65 0x78 0x70 0x6f 0x72 0x74 0x20 0x7b 0x7d
    assert.match(source, /0x65,0x78,0x70,0x6f,0x72,0x74,0x20,0x7b,0x7d/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
