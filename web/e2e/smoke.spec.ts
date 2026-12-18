import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The minimum CSP, read from the document that governs it (docs/privacy.md, Site hardening).
function cspFromPrivacyDoc(): string {
  const doc = readFileSync(fileURLToPath(new URL('../../docs/privacy.md', import.meta.url)), 'utf8');
  const block = /Content Security Policy[\s\S]*?```[^\n]*\n([\s\S]*?)```/.exec(doc)?.[1];
  if (!block) throw new Error('the CSP block is missing from docs/privacy.md');
  return block.replace(/;\s*\n\s*/g, '; ').trim();
}

const engine = (page: Page) => page.getByTestId('engine-status');
const numberAttr = async (page: Page, name: string) => Number(await engine(page).getAttribute(name));

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
});

test('the CSP meta tag is the documented minimum, and the browser enforces it', async ({ page }) => {
  await page.goto('/');
  const content = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(content).toBe(cspFromPrivacyDoc());

  // Positive controls: the policy must actually block what it says it blocks. (An eval() check is not possible:
  // code run through page.evaluate is exempt from the page's CSP.)
  const outcome = await page.evaluate(() => {
    const w = window as unknown as { __csp: string[]; __inlineRan?: boolean };
    const inline = document.createElement('script');
    inline.textContent = 'window.__inlineRan = true';
    document.head.append(inline);
    const foreign = document.createElement('script');
    foreign.src = 'https://example.invalid/third-party.js';
    document.head.append(foreign);
    return new Promise<{ inlineRan: boolean; violations: string[] }>((resolve) =>
      setTimeout(() => resolve({ inlineRan: w.__inlineRan === true, violations: [...w.__csp] }), 200),
    );
  });
  expect(outcome.inlineRan).toBe(false);
  expect(outcome.violations.some((v) => v.startsWith('script-src') && v.includes('example.invalid'))).toBe(true);
  expect(outcome.violations.length).toBeGreaterThanOrEqual(2);
});

test('the app starts, the engine reaches ready, and a note gives non-silent output', async ({ page }) => {
  const requests: string[] = [];
  const problems: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'LLM Synth' })).toBeVisible();

  // A first gesture resumes the AudioContext; the engine then reports ready.
  const key = page.locator('[data-note="60"]');
  const box = (await key.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await page.mouse.down();
  await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });

  // The worklet's own peak report: the core is producing sound while the key is down.
  await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBeGreaterThan(0.05);
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);

  // And it goes quiet after the key is released.
  await page.mouse.up();
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
  await expect.poll(() => numberAttr(page, 'data-peak')).toBe(0);

  // CSP enforced and nothing third-party.
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  const origin = new URL(page.url()).origin;
  const foreign = requests.filter((u) => !u.startsWith(origin) && !u.startsWith('blob:'));
  expect(foreign).toEqual([]);
  expect(problems).toEqual([]);
});

test('the production build has no pseudo-locale, and <html lang> is the active language', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('language-select').locator('option')).toHaveText(['English']);
  await expect(engine(page)).toHaveText(/^(Loading the engine\.\.\.|Engine ready)$/);
});

test('a higher click on the key plays softer than a low one', async ({ page }) => {
  await page.goto('/');
  const key = page.locator('[data-note="60"]');
  const box = (await key.boundingBox())!;
  const peakAt = async (fraction: number) => {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * fraction);
    await page.mouse.down();
    await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
    await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.waitForTimeout(400); // past the attack
    const peak = await numberAttr(page, 'data-peak');
    await page.mouse.up();
    await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
    return peak;
  };
  const soft = await peakAt(0.05);
  const hard = await peakAt(0.95);
  expect(hard).toBeGreaterThan(soft);
});
