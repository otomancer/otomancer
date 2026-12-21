import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

// The Plugin window's page (docs/plugin-window.md), built by `build:plugin-ui`, with a stand-in for what the helper
// process gives it: the bridge to the instance and the request for the keyboard.

interface Stub {
  sent: { t: string }[];
  keyboard: boolean[];
}

async function open(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { stub: Stub; otomancerSend(line: string): void; otomancerKeyboard(typing: boolean): void; otomancerReceive(line: string): void };
    w.stub = { sent: [], keyboard: [] };
    w.otomancerKeyboard = (typing) => void w.stub.keyboard.push(typing);
    w.otomancerSend = (line) => {
      const message = JSON.parse(line) as { t: string };
      w.stub.sent.push(message);
      if (message.t === 'hello') setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'state', json: null, macros: [0, 0, 0, 0], morphPosition: 0 })));
    };
  });
  await page.goto('/plugin.html');
  await expect(page.getByTestId('perform-mode')).toBeVisible();
}

const stub = (page: Page) => page.evaluate(() => (window as unknown as { stub: Stub }).stub);
const played = async (page: Page) => (await stub(page)).sent.filter((m) => ['noteOn', 'transport', 'latch', 'allNotesOff'].includes(m.t));

test('the computer keyboard plays no notes and drives nothing, and the page says nothing about it', async ({ page }) => {
  await open(page);
  for (const key of ['z', 'x', 'q', 'Space', 'Digit1', 'Shift+Backspace']) await page.keyboard.press(key);
  expect(await played(page)).toEqual([]);
  for (const id of ['key-labels', 'key-cap', 'keymap-open', 'keyboard-focus', 'keys-indicator', 'keyboard-hint']) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.locator('.keyboard button').first()).not.toHaveAttribute('title', /\(/);
});

test('the page asks for the keyboard only while a text field has focus', async ({ page }) => {
  await open(page);
  const wanted = async () => (await stub(page)).keyboard.at(-1) ?? false;
  await page.getByTestId('open-library').click();
  expect(await wanted()).toBe(false);
  await page.getByTestId('rail-search').click();
  await expect.poll(wanted).toBe(true);
  // A second click asks again: the Plugin host may have taken the keyboard back meanwhile.
  const asked = (await stub(page)).keyboard.length;
  await page.getByTestId('rail-search').click();
  await expect.poll(async () => (await stub(page)).keyboard.length).toBeGreaterThan(asked);
  await page.keyboard.press('Escape');
  await expect.poll(wanted).toBe(false);
  // Closing the drawer takes the field away while it has focus.
  await page.getByTestId('rail-search').click();
  await expect.poll(wanted).toBe(true);
  await page.getByTestId('drawer-close').click();
  await expect.poll(wanted).toBe(false);
});

// The narrowest window the Plugin allows (plugin/src/gui/window_size.h): the layout fits it with nothing cut off.
test('the layout fits the minimum window width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await open(page);
  const overflow = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('button, input, select, h1, h3, canvas')]
        .filter((el) => el.getBoundingClientRect().width > 0 && (el.getBoundingClientRect().right > innerWidth + 0.5 || el.getBoundingClientRect().left < -0.5))
        .map((el) => `${el.tagName} ${(el as HTMLElement).dataset.testid ?? el.textContent?.slice(0, 20)}`),
    );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  expect(await overflow()).toEqual([]);
  // Nor on top of each other: the four Macro knobs stand side by side.
  const knobs = await page.locator('[data-testid^="macro-knob-"]').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON() as DOMRect));
  expect(knobs).toHaveLength(4);
  for (let i = 1; i < 4; i++) expect(knobs[i]!.left).toBeGreaterThanOrEqual(knobs[i - 1]!.right);
});
