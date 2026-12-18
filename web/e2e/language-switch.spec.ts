import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// Switching the UI language while a note sounds (docs/localization.md, Detection and switching): the page does not
// reload, the sound does not stop, and the UI re-renders in place. Real languages other than English arrive with
// later tickets; the development build's pseudo-locale (en-XA) stands in for them.

const engine = (page: Page) => page.getByTestId('engine-status');
const numberAttr = async (page: Page, name: string) => Number(await engine(page).getAttribute(name));

test('switching the language while a note sounds re-renders in place and the sound continues', async ({ page }) => {
  const problems: string[] = [];
  const navigations: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) navigations.push(f.url());
  });

  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.evaluate(() => {
    (window as unknown as { __notReloaded: boolean }).__notReloaded = true;
  });

  // A note sounds, and keeps sounding through the switch.
  const key = page.locator('[data-note="60"]');
  const box = (await key.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await page.mouse.down();
  await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
  await expect(engine(page)).toHaveText('Engine ready');
  await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBeGreaterThan(0.05);
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);

  await page.getByTestId('language-select').selectOption('en-XA');

  // The UI re-rendered, and `<html lang>` follows.
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
  await expect(engine(page)).toHaveText(/^\[.*Ëñĝ.*\]$/);
  await expect(page.locator('.hint')).toHaveText(/^\[.+\]$/);
  await expect(page.locator('[data-note="60"]')).toHaveAttribute('aria-label', /^\[.*60.*\]$/);

  // No reload: the page's own state survived, and the main frame never navigated again.
  expect(await page.evaluate(() => (window as unknown as { __notReloaded?: boolean }).__notReloaded)).toBe(true);
  expect(navigations).toHaveLength(1);

  // The same note is still held and still sounding, without having been restarted.
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
  await expect.poll(() => numberAttr(page, 'data-peak')).toBeGreaterThan(0.05);
  await page.waitForTimeout(500);
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
  await expect.poll(() => numberAttr(page, 'data-peak')).toBeGreaterThan(0.05);

  // Back to English, still sounding; then the note ends normally.
  await page.getByTestId('language-select').selectOption('en');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(engine(page)).toHaveText('Engine ready');
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
  await page.mouse.up();
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
  expect(problems).toEqual([]);
});

test('the chosen language is remembered across a reload', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('language-select').selectOption('en-XA');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
  await expect(page.getByTestId('language-select')).toHaveValue('en-XA');
});
