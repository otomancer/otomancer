import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// A Reference image in Generate mode ([Reference image](../../docs/reference-image.md)): preparation in the real browser,
// what is sent, and the messages. The provider is a stand-in served by the test; no key is real.

const KEY = 'sk-e2e-IMAGE-1357';
const glassRain = JSON.parse(readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8'));
const READING = 'Rain on a window at night, cool and slow.';
/** The stand-in's answer: with the reading first for an image request, as the schema demands, without it for a text-only one. */
const streamOf = (answer: string): string =>
  [
    { type: 'response.created' },
    ...(answer.match(/[\s\S]{1,200}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 900, output_tokens: 1100 } } },
  ]
    .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
    .join('');
const imageStream = streamOf(JSON.stringify({ imageReading: READING, ...glassRain }));
const textStream = streamOf(JSON.stringify(glassRain));
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };

/** Stands in for OpenAI: records the bodies, answers with `statuses[i]` (200 when none are left). */
async function provider(page: Page, statuses: number[] = [], errorBody = '{"error":{"message":"no"}}') {
  const bodies: string[] = [];
  await page.addInitScript((key) => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: key } })), KEY);
  await page.route('https://api.openai.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    bodies.push(route.request().postData() ?? '');
    const status = statuses[bodies.length - 1] ?? 200;
    if (status !== 200) return route.fulfill({ status, headers: { ...cors, 'content-type': 'application/json' }, body: errorBody });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: bodies.at(-1)!.includes('"input_image"') ? imageStream : textStream });
  });
  return bodies;
}

const imageUrlOf = (body: string): string => JSON.parse(body).input.at(-1).content.find((c: { type: string }) => c.type === 'input_image').image_url;
const jpegOf = (url: string): Buffer => {
  expect(url.startsWith('data:image/jpeg;base64,')).toBe(true);
  return Buffer.from(url.slice('data:image/jpeg;base64,'.length), 'base64');
};

/** A JPEG of `width` x `height` from the browser's own encoder: red on the left half, blue on the right, no metadata. */
async function makeJpeg(page: Page, width: number, height: number): Promise<Buffer> {
  const base64 = await page.evaluate(
    async ([w, h]) => {
      const c = document.createElement('canvas');
      c.width = w!;
      c.height = h!;
      const g = c.getContext('2d')!;
      g.fillStyle = '#ff0000';
      g.fillRect(0, 0, w! / 2, h!);
      g.fillStyle = '#0000ff';
      g.fillRect(w! / 2, 0, w! / 2, h!);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.95));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    },
    [width, height],
  );
  return Buffer.from(base64, 'base64');
}

/** An APP1 Exif segment with Orientation 6 and a GPS position (45 deg 30' N), spliced in after the SOI. */
function withExif(jpeg: Buffer): Buffer {
  const tiff = Buffer.alloc(68 + 24);
  tiff.write('II', 0, 'latin1');
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8); // IFD0: two entries
  tiff.writeUInt16LE(0x0112, 10); // Orientation = 6
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(6, 18);
  tiff.writeUInt16LE(0x8825, 22); // GPS IFD pointer
  tiff.writeUInt16LE(4, 24);
  tiff.writeUInt32LE(1, 26);
  tiff.writeUInt32LE(38, 30);
  tiff.writeUInt32LE(0, 34); // no next IFD
  tiff.writeUInt16LE(2, 38); // GPS IFD: LatitudeRef and Latitude
  tiff.writeUInt16LE(1, 40);
  tiff.writeUInt16LE(2, 42);
  tiff.writeUInt32LE(2, 44);
  tiff.write('N\0', 48, 'latin1');
  tiff.writeUInt16LE(2, 52);
  tiff.writeUInt16LE(5, 54);
  tiff.writeUInt32LE(3, 56);
  tiff.writeUInt32LE(68, 60);
  tiff.writeUInt32LE(0, 64); // no next IFD
  for (const [i, [n, d]] of [[45, 1], [30, 1], [0, 1]].entries()) {
    tiff.writeUInt32LE(n!, 68 + i * 8);
    tiff.writeUInt32LE(d!, 72 + i * 8);
  }
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const segment = Buffer.concat([Buffer.from([0xff, 0xe1]), Buffer.from([(body.length + 2) >> 8, (body.length + 2) & 0xff]), body]);
  return Buffer.concat([jpeg.subarray(0, 2), segment, jpeg.subarray(2)]);
}

/** Decodes a JPEG in the page and reads the pixel at (x, y) as fractions of the width and height. */
async function decode(page: Page, jpeg: Buffer, points: [number, number][]) {
  return page.evaluate(
    async ([base64, pts]) => {
      const bytes = Uint8Array.from(atob(base64 as string), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
      const c = document.createElement('canvas');
      c.width = bitmap.width;
      c.height = bitmap.height;
      const g = c.getContext('2d')!;
      g.drawImage(bitmap, 0, 0);
      const pixels = (pts as [number, number][]).map(([fx, fy]) => [...g.getImageData(Math.min(bitmap.width - 1, Math.floor(fx * bitmap.width)), Math.min(bitmap.height - 1, Math.floor(fy * bitmap.height)), 1, 1).data]);
      return { width: bitmap.width, height: bitmap.height, pixels };
    },
    [jpeg.toString('base64'), points] as const,
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
});

const attach = (page: Page, file: { name: string; mimeType: string; buffer: Buffer }) => page.getByTestId('image-input').setInputFiles(file);
const noCspViolations = async (page: Page) => expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);

test('a photo with GPS and orientation: the prepared copy is an upright JPEG of at most 768 px with no metadata, and an image alone generates', async ({ page }) => {
  const bodies = await provider(page);
  await page.goto('/');
  const photo = withExif(await makeJpeg(page, 1600, 800));
  // Fixture check: the file really carries the GPS block and the orientation.
  expect(photo.includes(Buffer.from('Exif\0\0', 'latin1'))).toBe(true);

  await expect(page.getByTestId('generate')).toBeDisabled();
  await attach(page, { name: 'harbour.jpg', mimeType: 'image/jpeg', buffer: photo });
  await expect(page.getByTestId('image-thumbnail')).toBeVisible();
  await expect(page.getByTestId('image-disclosure')).toHaveText('A reduced copy, without metadata, is sent to OpenAI.');
  await expect(page.getByTestId('generate')).toBeEnabled(); // no Prompt: the image is enough
  await page.getByTestId('generate').click();

  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  await expect(page.getByTestId('card-image-reading')).toContainText(READING);
  await expect(page.getByTestId('turn-text')).toHaveText('From an image');
  expect(bodies).toHaveLength(1);
  const jpeg = jpegOf(imageUrlOf(bodies[0]!));
  // No metadata: no APP1 segment, and neither the Exif tag nor the GPS bytes anywhere.
  expect(jpeg.includes(Buffer.from('Exif', 'latin1'))).toBe(false);
  expect(jpeg.includes(Buffer.from([0xff, 0xe1]))).toBe(false);
  expect(jpeg.includes(Buffer.from('GPS', 'latin1'))).toBe(false);
  // Orientation 6 applied: the 1600x800 landscape is shown as 800x1600, so scaled to 384x768; red was on the left and is now on top.
  const decoded = await decode(page, jpeg, [[0.5, 0.1], [0.5, 0.9]]);
  expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 384, height: 768 });
  expect(decoded.pixels[0]![0]).toBeGreaterThan(200);
  expect(decoded.pixels[0]![2]).toBeLessThan(60);
  expect(decoded.pixels[1]![2]).toBeGreaterThan(200);
  expect(decoded.pixels[1]![0]).toBeLessThan(60);
  // The request is the image form: the reading first in the schema, the image beside the text, and the UI language named.
  const sent = JSON.parse(bodies[0]!);
  expect(Object.keys(sent.text.format.schema.properties)[0]).toBe('imageReading');
  expect(sent.input.at(-1).content[0].text).toMatch(/in English/);
  expect(bodies[0]!.includes(KEY)).toBe(false);
  await noCspViolations(page);
});

test('a small image is not enlarged, and transparency is flattened onto white', async ({ page }) => {
  const bodies = await provider(page);
  await page.goto('/');
  const png = Buffer.from(
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 300;
      c.height = 200;
      const g = c.getContext('2d')!;
      g.fillStyle = '#0000ff';
      g.fillRect(100, 60, 100, 80); // the rest stays fully transparent
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/png'));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let s = '';
      for (const b of bytes) s += String.fromCharCode(b);
      return btoa(s);
    }),
    'base64',
  );
  await attach(page, { name: 'logo.png', mimeType: 'image/png', buffer: png });
  await page.getByTestId('prompt-composer').fill('a bell');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  const decoded = await decode(page, jpegOf(imageUrlOf(bodies[0]!)), [[0.02, 0.02], [0.5, 0.5]]);
  expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 300, height: 200 });
  for (const channel of decoded.pixels[0]!.slice(0, 3)) expect(channel).toBeGreaterThan(245);
  expect(decoded.pixels[1]![2]).toBeGreaterThan(200);
  expect(decoded.pixels[1]![0]).toBeLessThan(60);
  // With a Prompt, the Prompt leads and no language is asked for.
  const text: string = JSON.parse(bodies[0]!).input.at(-1).content[0].text;
  expect(text.startsWith('Prompt: a bell')).toBe(true);
  expect(text).not.toMatch(/There is no Prompt/);
});

test('an SVG and a file that is not an image give a message before any request, and keep Generate off', async ({ page }) => {
  const bodies = await provider(page);
  await page.goto('/');
  await attach(page, { name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>') });
  await expect(page.getByTestId('image-error')).toContainText('SVG');
  await expect(page.getByTestId('image-thumbnail')).toHaveCount(0);
  await expect(page.getByTestId('generate')).toBeDisabled();
  // An SVG with no type and no extension is found by its content.
  await attach(page, { name: 'noext', mimeType: 'application/octet-stream', buffer: Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>') });
  await expect(page.getByTestId('image-error')).toContainText('SVG');
  await attach(page, { name: 'notes.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('this is not a picture at all') });
  await expect(page.getByTestId('image-error')).toContainText('cannot read that file');
  await expect(page.getByTestId('generate')).toBeDisabled();
  expect(bodies).toHaveLength(0);
});

test('Remove takes the image away, and Generate is off again without a Prompt', async ({ page }) => {
  await provider(page);
  await page.goto('/');
  await attach(page, { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 200, 100) });
  await expect(page.getByTestId('generate')).toBeEnabled();
  await page.getByTestId('image-remove').click();
  await expect(page.getByTestId('image-thumbnail')).toHaveCount(0);
  await expect(page.getByTestId('generate')).toBeDisabled();
});

test('Retry sends the same image again', async ({ page }) => {
  const bodies = await provider(page, [401]);
  await page.goto('/');
  await attach(page, { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 640, 480) });
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('variation-failed')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('turn-retry').click();
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  expect(bodies).toHaveLength(2);
  expect(imageUrlOf(bodies[1]!)).toBe(imageUrlOf(bodies[0]!));
});

test('without an image, the request is the text-only one', async ({ page }) => {
  const bodies = await provider(page);
  await page.goto('/');
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('turn-text')).toHaveText('glassy rain');
  await expect.poll(() => bodies.length).toBe(1);
  const sent = JSON.parse(bodies[0]!);
  expect(typeof sent.input.at(-1).content).toBe('string');
  expect(Object.keys(sent.text.format.schema.properties)).not.toContain('imageReading');
});

test('Refine offers no image', async ({ page }) => {
  await provider(page);
  await page.goto('/');
  await page.getByTestId('mode-refine').click();
  await expect(page.getByTestId('image-row')).toHaveCount(0);
  await page.getByTestId('mode-new').click();
  await expect(page.getByTestId('image-row')).toBeVisible();
});

test('Settings names the attached image in the key disclosure and in what each request contains', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('add-key').click();
  await expect(page.getByTestId('disclosure-openai')).toContainText('Reference image');
  await expect(page.getByTestId('disclosure-openai')).toContainText('reduced copy without metadata');
  await page.getByTestId('disclosure-details-openai').click();
  await expect(page.getByTestId('privacy-section')).toContainText('a reduced copy of it, without metadata');
});

test('every provider offers an image', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { anthropic: 'sk-ant-e2e-1' } }));
    localStorage.setItem('otomancer.settings', JSON.stringify({ version: 1, provider: 'anthropic' }));
  });
  await page.goto('/');
  await expect(page.getByTestId('image-unsupported')).toHaveCount(0);
  await expect(page.getByTestId('image-attach')).toBeEnabled();
});

// The wording is from forum reports (docs/reference-image.md, findings), not measured.
const REFUSED = '{"error":{"message":"Invalid content type. image_url is only supported by certain models.","type":"invalid_request_error"}}';

test('a model that takes no image: one request, no retry, no fallback, a way out; the text alone generates when there is a Prompt', async ({ page }) => {
  const bodies = await provider(page, [400], REFUSED);
  await page.goto('/');
  await attach(page, { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 320, 240) });
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  const failed = page.getByTestId('variation-failed');
  await expect(failed).toBeVisible({ timeout: 15_000 });
  await expect(failed).toHaveAttribute('data-failure', 'image_rejected');
  await expect(failed).toContainText('This model does not accept images.');
  await expect(page.getByTestId('image-change-model')).toBeVisible();
  // No automatic retry and no unconstrained fallback.
  await page.waitForTimeout(1500);
  expect(bodies).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('otomancer.settings') ?? '')).not.toContain('unconstrainedModels');
  await page.getByTestId('image-text-only').click();
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  expect(bodies).toHaveLength(2);
  const sent = JSON.parse(bodies[1]!);
  expect(sent.input.at(-1).content).toContain('glassy rain');
  expect(JSON.stringify(sent)).not.toContain('input_image');
});

test('a refused image with no Prompt offers a change of model but no text-only generation', async ({ page }) => {
  await provider(page, [400], REFUSED);
  await page.goto('/');
  await attach(page, { name: 'a.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 320, 240) });
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('variation-failed')).toHaveAttribute('data-failure', 'image_rejected', { timeout: 15_000 });
  await expect(page.getByTestId('image-change-model')).toBeVisible();
  await expect(page.getByTestId('image-text-only')).toHaveCount(0);
});

test('the thread shows the thumbnail, and the Generation record keeps one of at most 256 px, not the 768 px copy', async ({ page }) => {
  await provider(page);
  await page.goto('/');
  await attach(page, { name: 'wide.jpg', mimeType: 'image/jpeg', buffer: await makeJpeg(page, 1600, 800) });
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  const thumb = page.getByTestId('turn-thumbnail');
  await expect(thumb).toBeVisible();
  // Drawn on a canvas (no img-src in the CSP): 256 x 128 for a 2:1 picture, and not blank.
  const drawn = await thumb.locator('canvas').evaluate((c: HTMLCanvasElement) => ({ w: c.width, h: c.height, any: c.getContext('2d')!.getImageData(0, 0, 1, 1).data[3] }));
  expect(drawn).toEqual({ w: 256, h: 128, any: 255 });
  const record = await page.evaluate(
    () =>
      new Promise<{ text: string; thumbnail: string; count: number }>((resolve, reject) => {
        const open = indexedDB.open('otomancer-library');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result.transaction('generations').objectStore('generations').getAll();
          all.onsuccess = () => resolve({ text: all.result[0].text, thumbnail: all.result[0].thumbnail, count: all.result.length });
        };
      }),
  );
  expect(record.count).toBe(1);
  expect(record.text).toBe('');
  const decoded = await decode(page, Buffer.from(record.thumbnail, 'base64'), [[0.5, 0.5]]);
  expect({ width: decoded.width, height: decoded.height }).toEqual({ width: 256, height: 128 });
  await noCspViolations(page);
});
