// The pure parts of Reference image preparation; the browser pipeline (decode, orientation, white, JPEG, metadata) is in e2e/image.spec.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LONG_SIDE, fitWithin, isSvg } from '../src/image/prepare.ts';

test('the long side is scaled down to 768, keeping the ratio; nothing is cropped or distorted', () => {
  assert.deepEqual(fitWithin(3000, 1500), { width: 768, height: 384 });
  assert.deepEqual(fitWithin(1500, 3000), { width: 384, height: 768 });
  assert.deepEqual(fitWithin(4000, 3000), { width: 768, height: 576 });
  assert.equal(MAX_LONG_SIDE, 768);
});

test('an image that fits is never enlarged', () => {
  assert.deepEqual(fitWithin(200, 100), { width: 200, height: 100 });
  assert.deepEqual(fitWithin(768, 768), { width: 768, height: 768 });
});

test('a very thin image keeps at least one pixel', () => {
  assert.deepEqual(fitWithin(10000, 3), { width: 768, height: 1 });
});

const bytes = (s: string) => new TextEncoder().encode(s);

test('SVG is found by its MIME type, its extension, or its content, because the type may be empty', () => {
  assert.equal(isSvg({ type: 'image/svg+xml', name: 'a.png' }, bytes('')), true);
  assert.equal(isSvg({ type: '', name: 'logo.SVG' }, bytes('')), true);
  assert.equal(isSvg({ type: '', name: 'noext' }, bytes('<?xml version="1.0"?>\n<!-- c -->\n<svg xmlns="http://www.w3.org/2000/svg"/>')), true);
  assert.equal(isSvg({ type: 'application/octet-stream', name: 'x' }, bytes('  <svg width="1"></svg>')), true);
  assert.equal(isSvg({ type: 'image/png', name: 'photo.png' }, Uint8Array.of(0x89, 0x50, 0x4e, 0x47)), false);
  assert.equal(isSvg({ type: 'image/jpeg', name: 'photo.jpg' }, Uint8Array.of(0xff, 0xd8, 0xff)), false);
});
