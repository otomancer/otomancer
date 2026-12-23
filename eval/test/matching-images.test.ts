// The 12 images of the blind matching test (docs/reference-image.md, Release bar): what is in the repository and under which licence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { loadMatchingImages } from '../src/matchingImages.ts';

test('12 images, each a real JPEG of reasonable size, with its source page, author and a public-domain licence', () => {
  const images = loadMatchingImages();
  assert.equal(images.length, 12);
  assert.equal(new Set(images.map((i) => i.id)).size, 12);
  assert.equal(new Set(images.map((i) => i.source)).size, 12);
  assert.equal(new Set(images.map((i) => i.subject)).size, 12, 'varied in subject');
  let total = 0;
  for (const image of images) {
    const bytes = readFileSync(image.path);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], `${image.id} is a JPEG`);
    total += bytes.length;
    assert.ok(bytes.length < 600_000, `${image.id} is small enough to keep`);
    assert.match(image.source, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
    assert.ok(image.author.length > 0, `${image.id} names its author`);
    assert.equal(image.license, 'CC0 1.0');
    assert.match(image.licenseUrl, /publicdomain\/zero\/1\.0/);
  }
  assert.ok(total < 5_000_000, `${total} bytes in all`);
  assert.ok(statSync(images[0]!.path).isFile());
});
