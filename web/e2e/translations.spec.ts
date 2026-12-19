import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The translated UI (docs/localization.md, Layout): the smoke test runs in German and Japanese, fails on text
// overflowing its control, and switches the language once while a note sounds. The browser's language selects the
// UI language, the way a first visit would. Production build, so every language is there as shipped.

const engine = (page: Page) => page.getByTestId('engine-status');
const numberAttr = async (page: Page, name: string) => Number(await engine(page).getAttribute(name));

/** Controls whose own text must fit in them. Ellipsis-truncated controls (Perform mode) show the full text as a tooltip and are exempt. */
const CONTROLS = 'button, a[href], label, select, input:not([type=range]):not([type=checkbox]), summary, [role=tab], [role=button], th, option';

/** The controls whose content is wider than their box, or whose text pokes out of it. */
async function overflowing(page: Page): Promise<string[]> {
  return page.evaluate((selector) => {
    const bad: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue; // not shown
      const style = getComputedStyle(el);
      if (style.textOverflow === 'ellipsis') continue; // truncated on purpose, with a tooltip
      const describe = (why: string) => bad.push(`${why}: <${el.tagName.toLowerCase()}${el.dataset.testid ? ` data-testid=${el.dataset.testid}` : ''}> "${(el.textContent ?? el.getAttribute('value') ?? '').trim().slice(0, 60)}" box ${Math.round(box.width)}x${Math.round(box.height)}`);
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

for (const [tag, locale] of [['de', 'de-DE'], ['ja', 'ja-JP']] as const) {
  test.describe(`smoke in ${tag}`, () => {
    test.use({ locale, viewport: { width: 1280, height: 800 } });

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

      // Every screen the user reaches without a Generation: Generate mode, each Settings section, Perform mode.
      const found: string[] = [];
      const scan = async (where: string) => found.push(...(await overflowing(page)).map((p) => `${where}: ${p}`));
      await scan('generate');
      // The design panel's tabs (Edit, Pattern, Morph, ...).
      for (const tab of ['pattern', 'morph', 'edit']) {
        await page.getByTestId(`tab-${tab}`).click();
        await scan(`design ${tab}`);
      }
      await page.getByTestId('settings').click();
      for (const section of ['providers', 'midi', 'language', 'privacy', 'storage']) {
        await page.getByTestId(`settings-tab-${section}`).click();
        await scan(`settings ${section}`);
      }
      await page.getByTestId('settings-close').click();
      await page.getByTestId('view-perform').click();
      await expect(page.getByTestId('perform-mode')).toBeVisible();
      await scan('perform');
      await page.getByTestId('view-generate').click();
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
      await expect.poll(() => numberAttr(page, 'data-peak')).toBeGreaterThan(0.05);
      await page.mouse.up();
      await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
      expect(problems).toEqual([]);
    });
  });
}
