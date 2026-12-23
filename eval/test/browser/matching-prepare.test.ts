// The harness prepares an image with the app's own module, in the browser that runs it (docs/reference-image.md, Preparation).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromiumPreparer } from '../../src/prepareImage.ts';
import { loadMatchingImages } from '../../src/matchingImages.ts';

/** Width and height of a baseline JPEG, from its SOF marker. */
function jpegSize(bytes: Buffer): { width: number; height: number } {
  for (let i = 2; i < bytes.length; ) {
    const marker = bytes[i + 1]!;
    if (marker >= 0xc0 && marker <= 0xc3) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  throw new Error('no SOF marker');
}

test('an image is made the 768 px JPEG the app sends: long side 768, ratio kept, no metadata', async () => {
  const preparer = await chromiumPreparer();
  try {
    const [wave, lamp] = [loadMatchingImages().find((i) => i.id === 'sea-wave')!, loadMatchingImages().find((i) => i.id === 'neon-lamp')!];
    for (const [image, size] of [[wave, { width: 768, height: 512 }], [lamp, { width: 512, height: 768 }]] as const) {
      const prepared = await preparer.prepare(image.path);
      assert.equal(prepared.mediaType, 'image/jpeg');
      const bytes = Buffer.from(prepared.data, 'base64');
      assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff]);
      assert.deepEqual(jpegSize(bytes), size, image.id);
      assert.deepEqual({ width: prepared.width, height: prepared.height }, size);
      // Re-encoded from pixels: no EXIF segment, which the source of the wave has.
      assert.equal(bytes.includes(Buffer.from('Exif\0\0')), false);
      assert.ok(bytes.length < readFileSync(image.path).length, 'smaller than the 1280 px source');
    }
    assert.ok(readFileSync(wave.path).includes(Buffer.from('Exif\0\0')), 'the test source does carry EXIF');
  } finally {
    await preparer.close();
  }
});
