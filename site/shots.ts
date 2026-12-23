// Screenshots of the real app on the production build, redone with one command:
//   pnpm build:wasm && pnpm build:web && node site/shots.ts
// The app is served by `vite preview` (production CSP). The language model is a stand-in: the provider's address is
// intercepted and answers with web/test/fixtures/glass-rain.arrays.json, the same fixture the end-to-end tests use,
// so no key and no network are involved. Everything else on the screen is the real interface.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const web = join(root, 'web');
const out = join(root, 'site/assets/shots');
mkdirSync(out, { recursive: true });
// Playwright lives in web/ (the end-to-end tests use it); only the part used here is typed.
interface Route { request(): { method(): string; postData(): string | null }; fulfill(o: { status: number; headers?: Record<string, string>; body?: string }): Promise<void> }
interface Locator { click(): Promise<void>; fill(v: string): Promise<void>; selectOption(v: string): Promise<unknown>; waitFor(o?: { timeout?: number }): Promise<void> }
interface Page {
  goto(u: string): Promise<unknown>; mouse: { click(x: number, y: number): Promise<void> }; waitForTimeout(ms: number): Promise<void>;
  getByTestId(id: string): Locator & { setInputFiles(f: string): Promise<void> }; locator(s: string): Locator & { getByTestId(id: string): Locator };
  addInitScript(f: () => void): Promise<void>; route(u: string, h: (r: Route) => Promise<void>): Promise<void>;
  screenshot(o: { path: string }): Promise<unknown>; context(): { close(): Promise<void> };
}
const { chromium } = createRequire(join(web, 'package.json'))('@playwright/test') as {
  chromium: { launch(): Promise<{ newContext(o: object): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> };
};

const port = 4175;
const base = `http://127.0.0.1:${port}`;
const server = spawn('pnpm', ['exec', 'vite', 'preview', '--host', '127.0.0.1', '--port', String(port), '--bypass-lock'], { cwd: web, stdio: 'ignore' });
const stop = () => server.kill();
process.on('exit', stop);

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('vite preview did not start');
}

const answer = readFileSync(join(web, 'test/fixtures/glass-rain.arrays.json'), 'utf8');
const sseFor = (text: string) => {
  const events = [
    ...(text.match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
};

// The picture shot answers with what a real Generation from that picture said (the matching test run), over the
// fixture's parameters.
const picture = join(root, 'eval/images/aurora.jpg');
const run = join(root, 'eval/runs/2026-12-23_gpt-6.2-sol_matching/patches');
const fromPicture = (variation: string) => {
  const { patch, provenance } = JSON.parse(readFileSync(join(run, `aurora_${variation}.json`), 'utf8'));
  const fixture = JSON.parse(answer);
  return JSON.stringify({
    imageReading: provenance.imageReading,
    ...fixture,
    name: patch.name,
    explanation: provenance.explanation,
    macros: fixture.macros.map((m: object, i: number) => ({ ...m, name: patch.macros[i].name })),
  });
};

await waitForServer();
const browser = await chromium.launch();
try {
  const open = async (width: number, height: number) => {
    const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: 'dark', locale: 'en-US' });
    const page = await ctx.newPage();
    {
      await page.addInitScript(() => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-screenshots' } })));
      await page.route('https://api.openai.com/**', async (route) => {
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const body = route.request().postData() ?? '';
        const name = body.includes('along one axis: movement') ? 'Glass Rain, Moving' : body.includes('the sound source') ? 'Glass Rain, Other Source' : 'Glass Rain';
        const text = body.includes('input_image') ? fromPicture(body.includes('along one axis: movement') || body.includes('the sound source') ? 'v3' : 'v1') : answer.replace('"Glass Rain"', JSON.stringify(name));
        return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sseFor(text) });
      });
    }
    await page.goto(base);
    await page.getByTestId('library-rail').waitFor();
    await page.mouse.click(1, 1); // a gesture lets the AudioContext run, which the engine needs to report ready
    await page.locator('[data-testid="engine-status"][data-status="ready"]').waitFor({ timeout: 15_000 });
    return page;
  };
  const load = (page: Page, slug: string) => page.locator(`[data-testid="rail-row"][data-id="factory:${slug}"]`).getByTestId('rail-load').click();
  const shot = (page: Page, file: string) => page.screenshot({ path: join(out, file) });

  let page = await open(1440, 1100);
  await load(page, 'glacier-pad');
  await shot(page, 'start.png');
  await page.context().close();

  page = await open(390, 844);
  await shot(page, 'phone.png');
  await page.context().close();

  page = await open(1440, 1100);
  await page.getByTestId('variations-count').selectOption('3');
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await page.locator('[data-testid="turn"][data-status="done"]').waitFor({ timeout: 30_000 });
  await shot(page, 'variations.png');
  await page.context().close();

  page = await open(1440, 1100);
  await page.getByTestId('variations-count').selectOption('2');
  await page.getByTestId('image-input').setInputFiles(picture);
  await page.getByTestId('image-thumbnail').waitFor();
  await page.getByTestId('generate').click();
  await page.locator('[data-testid="turn"][data-status="done"]').waitFor({ timeout: 30_000 });
  await shot(page, 'image.png');
  await page.context().close();

  page = await open(1440, 1100);
  await load(page, 'moonlit-harp');
  await page.getByTestId('tab-morph').click();
  await page.getByTestId('morph-engage').click();
  await page.locator('[data-testid="rail-row"][data-id="factory:glacier-pad"]').getByTestId('rail-use-b').click();
  await page.getByTestId('morph-position').fill('0.5').catch(() => undefined);
  await shot(page, 'morph.png');
  await page.context().close();

  page = await open(1440, 1100);
  await load(page, 'kalimba-ripples');
  await page.getByTestId('view-perform').click();
  await page.mouse.click(1, 1); // a gesture lets the AudioContext run
  await page.locator('[data-testid="engine-status"][data-status="ready"]').waitFor({ timeout: 15_000 });
  await page.getByTestId('pattern-play').click();
  await page.waitForTimeout(2500);
  await shot(page, 'perform.png');
  await page.context().close();
} finally {
  await browser.close();
  stop();
}
console.log('screenshots written to site/assets/shots');
