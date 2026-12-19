import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The translated UI (docs/localization.md, Layout): the smoke test runs in German and Japanese, fails on text
// overflowing its control, and switches the language once while a note sounds. The browser's language selects the
// UI language, the way a first visit would. Production build, so every language is there as shipped.

const engine = (page: Page) => page.getByTestId('engine-status');
const numberAttr = async (page: Page, name: string) => Number(await engine(page).getAttribute(name));

/** Controls whose own text must fit in them. Ellipsis-truncated controls (Perform mode) show the full text as a tooltip and are exempt. */
const CONTROLS = 'button, a[href], label, select, input:not([type=range]):not([type=checkbox]), summary, [role=tab], [role=button], th, option';

/**
 * The controls whose content is wider than their box, or whose text pokes out of it. An element that truncates with an
 * ellipsis is allowed only when it says what it truncates, in a `title` of its own or of an ancestor.
 */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>('*')) {
      const style = getComputedStyle(el);
      const ellipsis = style.textOverflow === 'ellipsis';
      if (!ellipsis && !el.matches(selector)) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue; // not shown
      const describe = (why: string) => bad.push(`${why}: <${el.tagName.toLowerCase()}${el.dataset.testid ? ` data-testid=${el.dataset.testid}` : ''}> "${(el.textContent ?? el.getAttribute('value') ?? '').trim().slice(0, 60)}" box ${Math.round(box.width)}x${Math.round(box.height)}`);
      if (ellipsis) {
        if (el.scrollWidth > el.clientWidth + 1 && !el.closest('[title], [aria-label]')) describe('truncated with no tooltip');
        continue; // truncated on purpose
      }
      if (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) describe(`content ${el.scrollWidth}px in ${el.clientWidth}px`);
      // Text of a control that overflows a box without scroll size (overflow: visible inside a fixed-width parent).
      const range = document.createRange();
      range.selectNodeContents(el);
      if (el.children.length === 0 && el.textContent?.trim() && range.getBoundingClientRect().right > box.right + 1) describe('text past the right edge');
    }
    if (document.documentElement.scrollWidth > window.innerWidth + 1) bad.push(`page is ${document.documentElement.scrollWidth}px wide in a ${window.innerWidth}px window`);
    return bad;
  }, CONTROLS);
}

/** A Generation answered at the network seam from the glass-rain fixture, so the thread, a Variation card and a Library row exist. */
async function generateOne(page: Page) {
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const events = [
    ...(answer.match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  await page.route('https://api.openai.com/**', (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
  });
  await page.keyboard.press('Enter');
  await page.keyboard.type('glassy rain');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  await page.keyboard.press('Escape');
}

for (const [tag, locale] of [['de', 'de-DE'], ['ja', 'ja-JP']] as const) {
  test.describe(`smoke in ${tag}`, () => {
    test.use({ locale, viewport: { width: 1280, height: 800 } });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('llm-synth.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-e2e-OVERFLOW-1' } })));
    });

    test(`smoke: no text overflows its control in ${tag}, and switching the language once keeps a note sounding`, async ({ page }) => {
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', tag);
      await page.mouse.click(1, 1);
      await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
      // The UI is not English: the engine status is a message.
      await expect(engine(page)).not.toHaveText('Engine ready');

      // Positive control: the check must be able to fail, on a control whose text is wider than the control.
      await page.evaluate(() => {
        const b = document.createElement('button');
        b.id = 'overflow-control';
        b.style.cssText = 'width: 40px; overflow: visible; white-space: nowrap; position: fixed; top: 0; left: 0';
        b.textContent = 'a label much wider than forty pixels';
        document.body.append(b);
      });
      expect((await overflowing(page)).filter((p) => p.includes('a label much wider'))).not.toHaveLength(0);
      await page.evaluate(() => document.getElementById('overflow-control')?.remove());

      // Every screen the user reaches, at a wide and at a narrow window, before and after a Generation (the thread,
      // a Variation card and a Library row): Generate mode, its design tabs, each Settings section, Perform mode.
      const found: string[] = [];
      let width = 1280;
      const scan = async (where: string) => found.push(...(await overflowing(page)).map((p) => `${where} @${width}: ${p}`));
      const screens = async (when: string) => {
        await scan(`${when} generate`);
        for (const tab of ['pattern', 'morph', 'edit']) {
          await page.getByTestId(`tab-${tab}`).click();
          await scan(`${when} design ${tab}`);
        }
        await page.getByTestId('settings').click();
        for (const section of ['providers', 'midi', 'language', 'privacy', 'storage']) {
          await page.getByTestId(`settings-tab-${section}`).click();
          await scan(`${when} settings ${section}`);
        }
        await page.getByTestId('settings-close').click();
        await page.getByTestId('view-perform').click();
        await expect(page.getByTestId('perform-mode')).toBeVisible();
        await scan(`${when} perform`);
        await page.getByTestId('view-generate').click();
      };
      for (width of [1280, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await screens('start');
      }
      await generateOne(page);
      for (width of [1280, 1024]) {
        await page.setViewportSize({ width, height: 800 });
        await screens('thread');
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      expect(found).toEqual([]);

      // One switch while a note sounds: the page is not reloaded and the note keeps sounding.
      await page.evaluate(() => {
        (window as unknown as { __notReloaded: boolean }).__notReloaded = true;
      });
      await page.getByTestId('settings').click();
      await page.getByTestId('settings-tab-language').click();
      await expect(page.getByTestId('language-select').locator('option')).toHaveText(['English', 'Italiano', 'Français', 'Español', 'Deutsch', '日本語', '简体中文']);
      const key = page.locator('[data-note="60"]');
      await key.scrollIntoViewIfNeeded();
      const box = (await key.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
      await page.mouse.down();
      await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
      await page.getByTestId('language-select').selectOption('en');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(engine(page)).toHaveText('Engine ready');
      expect(await page.evaluate(() => (window as unknown as { __notReloaded?: boolean }).__notReloaded)).toBe(true);
      await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
      await expect.poll(() => numberAttr(page, 'data-peak')).toBeGreaterThan(0.005); // the generated Patch is softer than Init
      await page.mouse.up();
      await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
      expect(problems).toEqual([]);
    });
  });
}
