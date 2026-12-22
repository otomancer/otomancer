import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';
import { definition, llmToPatch, patchToLlm } from '@otomancer/schema';

// Init and every other factory Patch: the rail's baseline row count on a fresh profile.
const FACTORY_ROWS = readdirSync(fileURLToPath(new URL('../../content/factory', import.meta.url))).filter((f) => f.endsWith('.json')).length;

// Both projects of playwright.config.ts run this file. The production project covers the shipped bundle; the
// development-build project adds the pseudo-locale, which stands in for the other languages until they exist.
const development = (testInfo: { project: { name: string } }) => testInfo.project.name === 'development-build';

// The minimum CSP, read from the document that governs it (docs/privacy.md, Site hardening).
function cspFromPrivacyDoc(): string {
  const doc = readFileSync(fileURLToPath(new URL('../../docs/privacy.md', import.meta.url)), 'utf8');
  const block = /Content Security Policy[\s\S]*?```[^\n]*\n([\s\S]*?)```/.exec(doc)?.[1];
  if (!block) throw new Error('the CSP block is missing from docs/privacy.md');
  return block.replace(/;\s*\n\s*/g, '; ').trim();
}

const engine = (page: Page) => page.getByTestId('engine-status');
const numberAttr = async (page: Page, name: string) => Number(await engine(page).getAttribute(name));

// Notes are refused while the engine loads, so tests that play wait for ready first. A click is the gesture that
// lets the AudioContext run, which the engine needs before it reports ready.
async function engineReady(page: Page) {
  await page.mouse.click(1, 1);
  await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
}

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

  // The OpenRouter callback page is a document of its own, with the same policy, and runs under it.
  await page.goto('/oauth/openrouter.html');
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).toBe(cspFromPrivacyDoc());
  await expect(page.getByTestId('oauth-message')).not.toBeEmpty();
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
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
  await expect(page.getByRole('heading', { name: 'Otomancer' })).toBeVisible();

  // A first gesture resumes the AudioContext; the engine then reports ready.
  await engineReady(page);
  const key = page.locator('[data-note="60"]');
  await key.scrollIntoViewIfNeeded(); // the mouse API does not scroll by itself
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

test('the Edit table lists all 83 parameters, an edit marks the Patch, and undo and redo work from the keyboard', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.goto('/');
  await expect(page.getByTestId('library-rail')).toBeVisible();
  await expect(page.getByTestId('thread')).toBeVisible();
  await expect(page.locator('[data-param]')).toHaveCount(83);
  await expect(page.getByTestId('edited-marker')).toHaveCount(0);
  await expect(page.getByTestId('undo')).toBeDisabled();

  const cutoff = page.locator('[data-param="filter.cutoff"] input[type="range"]');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/12,000 Hz/);
  await cutoff.focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^20 Hz$/);
  await expect(page.getByTestId('edited-marker')).toBeVisible();

  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/12,000 Hz/);
  await expect(page.getByTestId('edited-marker')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+Z');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^20 Hz$/);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+y');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^20 Hz$/);

  // Filters: search, group, changed only.
  await page.getByTestId('edit-changed-only').check();
  await expect(page.locator('[data-param]')).toHaveCount(1);
  await page.getByTestId('edit-changed-only').uncheck();
  await page.getByTestId('edit-search').fill('resonance');
  await expect(page.locator('[data-param="filter.resonance"]')).toHaveCount(1);
  await page.getByTestId('edit-search').fill('');
  await page.getByTestId('edit-group').selectOption('filter');
  await expect(page.locator('[data-param]')).not.toHaveCount(83);
  expect(problems).toEqual([]);
});

test('the production build lists the seven languages by their own names and no pseudo-locale, and <html lang> is the active language', async ({ page }, testInfo) => {
  test.skip(development(testInfo), 'the development build offers the pseudo-locale');
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-language').click();
  await expect(page.getByTestId('language-select').locator('option')).toHaveText(['English', 'Italiano', 'Français', 'Español', 'Deutsch', '日本語', '简体中文']);
  await expect(engine(page)).toHaveText(/^(Loading the engine\.\.\.|Engine ready)$/);
});

test('a higher click on the key plays softer than a low one', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  const key = page.locator('[data-note="60"]');
  await key.scrollIntoViewIfNeeded(); // the mouse API does not scroll by itself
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

// Switching the UI language while a note sounds (docs/localization.md, Detection and switching): the page does not
// reload, the sound does not stop, and the UI re-renders in place. Development build only (pseudo-locale en-XA);
// the de and ja runs are in translations.spec.ts.
test.describe('language switching', () => {
  test.beforeEach(({}, testInfo) => test.skip(!development(testInfo), 'needs the development build'));

  test('smoke: switching the language while a note sounds re-renders in place and the sound continues', async ({ page }) => {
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

    // A note sounds, and keeps sounding through the switch. The selector is in Settings › Language.
    await engineReady(page);
    await page.getByTestId('settings').click();
    await page.getByTestId('settings-tab-language').click();
    const key = page.locator('[data-note="60"]');
    await key.scrollIntoViewIfNeeded(); // the mouse API does not scroll by itself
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
    await expect(page.getByTestId('keyboard-hint')).toHaveText(/^\[.+\]$/);
    await expect(page.locator('[data-note="60"]')).toHaveAttribute('aria-label', /^\[.*60.*\]$/);

    // No reload: the page's own state survived, and the main frame never navigated again.
    expect(await page.evaluate(() => (window as unknown as { __notReloaded?: boolean }).__notReloaded)).toBe(true);
    expect(navigations).toHaveLength(1);

    // The same note is still held and still sounding, without having been restarted.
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

  test('smoke: the chosen language is remembered across a reload', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('settings').click();
    await page.getByTestId('settings-tab-language').click();
    await page.getByTestId('language-select').selectOption('en-XA');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-XA');
    await page.getByTestId('settings').click();
    await page.getByTestId('settings-tab-language').click();
    await expect(page.getByTestId('language-select')).toHaveValue('en-XA');
  });
});

test('a failed engine start shows the banner, and Restart engine brings it back with the Patch loaded', async ({ page }) => {
  // The core's .wasm cannot be fetched at first: the same state as a trap, reached from outside.
  let blocked = true;
  await page.route('**/otomancer_core.wasm', (route) => (blocked ? route.abort() : route.continue()));
  await page.goto('/');
  await expect(page.getByTestId('engine-banner')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('engine-banner')).toContainText('Your Patch is safe');
  await expect(page.getByTestId('engine-loading-overlay')).toHaveCount(0);

  // The Patch is still the app's: an edit made while the engine is stopped survives the restart.
  const cutoff = page.locator('[data-param="filter.cutoff"] input[type="range"]');
  await cutoff.focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^20 Hz$/);

  // No silent restart: still stopped. Notes are refused with a message.
  await page.locator('[data-note="60"]').scrollIntoViewIfNeeded();
  await page.locator('[data-note="60"]').dispatchEvent('pointerdown', { button: 0, pointerId: 1, clientY: 10 });
  await expect(page.getByTestId('notes-refused')).toBeVisible();
  await expect(engine(page)).toHaveAttribute('data-status', 'failed');

  blocked = false;
  await page.getByTestId('engine-restart').click();
  await expect(engine(page)).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
  await expect(page.getByTestId('engine-banner')).toHaveCount(0);
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^20 Hz$/);
  await expect(page.getByTestId('notes-refused')).toHaveCount(0);

  const key = page.locator('[data-note="60"]');
  await key.scrollIntoViewIfNeeded(); // the mouse API does not scroll by itself
  const box = (await key.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await page.mouse.down();
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await page.mouse.up();
});

test('arming a Macro and moving a parameter assigns a target; turning the knob shows the effective value; non-floats are refused', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  const mix = page.locator('[data-param="fx.reverb.mix"]');
  await expect(mix.locator('[data-testid="effective-fx.reverb.mix"]')).toHaveCount(0);

  await page.getByTestId('macro-assign-0').click();
  await expect(page.getByTestId('macro-armed-banner')).toBeVisible();
  // A non-float parameter is refused with a message and keeps its value.
  await page.locator('[data-param="voice.mode"] select').selectOption('mono');
  await expect(page.getByTestId('macro-notice')).toContainText('voice.mode');
  await expect(page.getByTestId('value-voice.mode')).toHaveText('poly');
  // Moving a float parameter makes the movement the offset; the base value stays.
  await mix.locator('input[type="range"]').fill('500');
  await expect(page.getByTestId('dot-fx.reverb.mix-0')).toBeVisible();
  await expect(page.getByTestId('value-fx.reverb.mix')).toHaveText('0 %');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('macro-armed-banner')).toHaveCount(0);

  // Macro 1 at full position: the effective value reflects the offset.
  await page.getByTestId('macro-knob-0').fill('1');
  await expect(page.getByTestId('effective-fx.reverb.mix')).toContainText('50', { timeout: 10_000 });

  // The editor shows the target and lets the user rename the Macro and remove the target.
  await page.getByTestId('macro-edit-0').click();
  await expect(page.getByTestId('macro-target')).toHaveCount(1);
  await expect(page.getByTestId('macro-target-count')).toHaveText('1 of 8 targets');
  await page.getByTestId('macro-rename').fill('Rain');
  await expect(page.getByTestId('macro-name-0')).toHaveText('Rain');
  await page.getByTestId('macro-target').getByRole('button').click();
  await expect(page.getByTestId('macro-target')).toHaveCount(0);
  await expect(page.getByTestId('dot-fx.reverb.mix-0')).toHaveCount(0);
});

test('the Pattern tab: nothing plays until Play, the top bar shows the Pattern while it runs, and Stop ends it', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('tab-pattern').click();
  await expect(page.getByTestId('pattern-play')).toBeDisabled(); // Init has no Pattern: mode off

  await page.getByTestId('pattern-mode').selectOption('arp');
  await page.getByTestId('pattern-chord-add').click();
  await page.getByTestId('pattern-steps-plus').click();
  await expect(page.getByTestId('pattern-steps-count')).toHaveText('2 of 16 steps');
  await expect(page.getByTestId('pattern-indicator')).toHaveCount(0);
  await expect(page.getByTestId('edited-marker')).toBeVisible();

  // The lane editor: a keyboard step on a bar moves the value.
  const bar = page.getByTestId('step-1').getByRole('slider');
  await bar.focus();
  await page.keyboard.press('ArrowDown');
  await expect(bar).toHaveAttribute('data-value', '99');

  await page.getByTestId('pattern-play').click();
  await expect(page.getByTestId('pattern-indicator')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBeGreaterThan(0);

  await page.getByTestId('pattern-play').click(); // Stop
  await expect(page.getByTestId('pattern-indicator')).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBe(0);
});

test('the tempo lock holds the tempo and is remembered across a reload', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('tab-pattern').click();
  await page.getByTestId('pattern-tempo').fill('90');
  await expect(page.getByTestId('pattern-tempo-value')).toHaveText('90 BPM');
  await page.getByTestId('pattern-tempo-lock').check();
  await page.getByTestId('pattern-tempo').fill('100');
  await expect(page.getByTestId('pattern-tempo-value')).toHaveText('100 BPM');
  await page.reload();
  await engineReady(page);
  await page.getByTestId('tab-pattern').click();
  await expect(page.getByTestId('pattern-tempo-lock')).toBeChecked(); // the setting is saved
});

test('the computer keyboard plays notes, types in text fields, and Panic silences everything', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  const indicator = page.getByTestId('keys-indicator');
  await expect(indicator).toHaveAttribute('data-keys', 'notes');

  // A note key by physical position; releasing it ends the note.
  await page.keyboard.down('KeyZ');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await page.keyboard.up('KeyZ');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);

  // Up shifts the octave shared with the on-screen keyboard, and it is saved.
  await page.keyboard.press('ArrowUp');
  await expect(page.getByTestId('octave-value')).toHaveText('Octave 1');
  await expect(page.locator('[data-note="72"]')).toBeVisible();
  await page.reload();
  await engineReady(page);
  await expect(page.getByTestId('octave-value')).toHaveText('Octave 1');
  await page.keyboard.press('ArrowDown');

  // Latch holds a released key; Panic silences it and turns Latch off.
  await page.keyboard.press('Digit1');
  await page.getByTestId('tab-pattern').click();
  await expect(page.getByTestId('pattern-latch')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('KeyZ');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await page.keyboard.press('Shift+Backspace');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
  await expect(page.getByTestId('pattern-latch')).toHaveAttribute('aria-pressed', 'false');

  // In a text field keys type: no note, and the indicator says so; leaving the field with Esc gives the keys back.
  await page.getByTestId('tab-edit').click();
  await page.getByTestId('edit-search').click();
  await expect(indicator).toHaveAttribute('data-keys', 'typing');
  await page.keyboard.type('zsx');
  await expect(page.getByTestId('edit-search')).toHaveValue('zsx');
  expect(await numberAttr(page, 'data-voices')).toBe(0);
  await page.keyboard.press('Escape');
  await expect(indicator).toHaveAttribute('data-keys', 'notes');

  // A clicked control gives up focus, so keys go straight back to notes.
  await page.getByTestId('octave-up').click();
  await expect(page.getByTestId('octave-value')).toHaveText('Octave 1');
  await page.keyboard.down('KeyZ');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await page.keyboard.up('KeyZ');

  // The key map opens from the keyboard button.
  await page.getByTestId('macro-assign-0').click();
  await page.getByTestId('keymap-open').click();
  await expect(page.getByTestId('keymap')).toBeVisible();
  // Esc closes the innermost layer only: the key map first, the armed Macro on the next press.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('keymap')).toHaveCount(0);
  await expect(page.getByTestId('macro-armed-banner')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('macro-armed-banner')).toHaveCount(0);
});

// A fake WebMIDI: `window.__midi` plugs and unplugs inputs and sends bytes, with the permission reported as `granted`.
async function installFakeMidi(page: Page, permission: 'granted' | 'prompt' = 'prompt') {
  await page.addInitScript((state) => {
    interface Port {
      id: string;
      name: string;
      state: string;
      onmidimessage: ((e: { data: Uint8Array }) => void) | null;
    }
    const ports = new Map<string, Port>();
    const access = { inputs: ports, onstatechange: null as null | (() => void) };
    const w = window as unknown as { __midi: unknown; __midiRequests: number };
    w.__midiRequests = 0;
    w.__midi = {
      plug: (id: string, name: string) => {
        ports.set(id, { id, name, state: 'connected', onmidimessage: null });
        access.onstatechange?.();
      },
      unplug: (id: string) => {
        const p = ports.get(id)!;
        p.state = 'disconnected';
        p.onmidimessage = null;
        access.onstatechange?.();
      },
      send: (id: string, ...bytes: number[]) => ports.get(id)?.onmidimessage?.({ data: Uint8Array.from(bytes) }),
    };
    (navigator as unknown as Record<string, unknown>).requestMIDIAccess = async () => {
      w.__midiRequests++;
      return access;
    };
    const query = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = (d) => (d.name === ('midi' as PermissionName) ? Promise.resolve({ state } as PermissionStatus) : query(d));
  }, permission);
}
type MidiApi = { plug(id: string, name: string): void; unplug(id: string): void; send(id: string, ...bytes: number[]): void };
const midi = <K extends keyof MidiApi>(page: Page, method: K, ...args: Parameters<MidiApi[K]>) =>
  page.evaluate(([m, a]) => ((window as unknown as { __midi: Record<string, (...x: unknown[]) => void> }).__midi[m as string] as (...x: unknown[]) => void)(...(a as unknown[])), [method, args] as const);

test('MIDI: enabling on a gesture, notes and the pedal, hot-plug toasts, learn with a moved CC, and pickup with its ghost', async ({ page }) => {
  await installFakeMidi(page);
  await page.goto('/');
  await engineReady(page);
  // Nothing is requested before the gesture; the indicator says there is no MIDI.
  expect(await page.evaluate(() => (window as unknown as { __midiRequests: number }).__midiRequests)).toBe(0);
  await expect(page.getByTestId('midi-indicator')).toContainText('no MIDI');
  await page.getByTestId('midi-enable').click();
  await expect(page.getByTestId('midi-enable')).toHaveCount(0);

  await midi(page, 'plug', 'k1', 'Test Keys');
  await expect(page.getByTestId('toast').first()).toContainText('Test Keys connected');
  await expect(page.getByTestId('midi-indicator')).toContainText('Test Keys');

  // A note, held past its release by the sustain pedal, then ended by lifting the pedal.
  await midi(page, 'send', 'k1', 0xb0, 64, 127);
  await midi(page, 'send', 'k1', 0x90, 60, 100);
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await midi(page, 'send', 'k1', 0x80, 60, 0);
  await page.waitForTimeout(300);
  expect(await numberAttr(page, 'data-voices')).toBe(1);
  await midi(page, 'send', 'k1', 0xb0, 64, 0);
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);

  // A held note is released when its device disconnects.
  await midi(page, 'send', 'k1', 0x90, 62, 100);
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await midi(page, 'unplug', 'k1');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
  await expect(page.getByTestId('midi-indicator')).toContainText('no MIDI');
  await midi(page, 'plug', 'k1', 'Test Keys');

  // Pickup: CC 16 is bound to Macro 1 (at 0). The controller far away only shows a ghost, and drives it once it crosses.
  await midi(page, 'send', 'k1', 0xb0, 16, 100);
  await expect(page.getByTestId('macro-ghost-0')).toBeVisible();
  await expect(page.getByTestId('macro-knob-0')).toHaveValue('0');
  await midi(page, 'send', 'k1', 0xb0, 16, 0);
  await midi(page, 'send', 'k1', 0xb0, 16, 127);
  await expect(page.getByTestId('macro-knob-0')).toHaveValue('1');
  await expect(page.getByTestId('macro-ghost-0')).toHaveCount(0);
  // The mouse moving the knob re-arms pickup.
  await page.getByTestId('macro-knob-0').fill('0.2');
  await expect(page.getByTestId('macro-ghost-0')).toBeVisible();

  // Learn: Macro 4 takes CC 16, which moves from Macro 1 with a toast; Esc cancels an armed learn; reserved CCs are refused.
  await page.getByTestId('macro-learn-3').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('macro-learn-3')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('macro-learn-3').click();
  await midi(page, 'send', 'k1', 0xb0, 64, 127);
  await expect(page.getByTestId('toast').last()).toContainText('reserved');
  await midi(page, 'send', 'k1', 0xb0, 16, 5);
  await expect(page.getByTestId('toast').last()).toContainText('CC 16 moved from Macro 1 to Macro 4');
  await expect(page.getByTestId('macro-cc-3')).toHaveText('CC 16');
  await expect(page.getByTestId('macro-cc-0')).toHaveCount(0);

  // Settings › MIDI lists the bindings, clears one and resets; the bindings survive a reload.
  await page.getByTestId('midi-indicator').click();
  await expect(page.getByTestId('midi-binding-3')).toContainText('CC 16');
  await page.getByTestId('midi-clear-1').click();
  await expect(page.getByTestId('midi-binding-1')).toContainText('Not bound');
  await page.reload();
  await engineReady(page);
  await expect(page.getByTestId('macro-cc-1')).toHaveCount(0);
  await expect(page.getByTestId('macro-cc-3')).toHaveText('CC 16');
  await page.getByTestId('midi-indicator').click();
  await page.getByTestId('midi-reset').click();
  await expect(page.getByTestId('macro-cc-0')).toHaveText('CC 16');
  await expect(page.getByTestId('macro-cc-1')).toHaveText('CC 17');
});

test('MIDI: a granted permission reconnects silently at start-up, and without WebMIDI nothing MIDI shows', async ({ page }) => {
  await installFakeMidi(page, 'granted');
  await page.goto('/');
  await engineReady(page);
  await expect(page.getByTestId('midi-indicator')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __midiRequests: number }).__midiRequests)).toBe(1);
  await expect(page.getByTestId('midi-enable')).toHaveCount(0);

  const bare = await page.context().newPage();
  await bare.addInitScript(() => delete (Navigator.prototype as unknown as Record<string, unknown>).requestMIDIAccess);
  await bare.goto('/');
  await engineReady(bare);
  await expect(bare.getByTestId('midi-indicator')).toHaveCount(0);
  await expect(bare.getByTestId('midi-enable')).toHaveCount(0);
  await expect(bare.getByTestId('macro-learn-0')).toHaveCount(0);
});

test('Library: a saved edit persists across a reload, loads from the rail, and ← / → step through the filter', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS); // Init and the other factory Patches
  await expect(page.getByTestId('rail-row').first()).toHaveAttribute('data-id', 'factory:init');

  // Edit, then Save: a new `saved` entry appears and the edited marker clears.
  const cutoff = page.locator('[data-param="filter.cutoff"] input[type="range"]');
  await cutoff.focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('edited-marker')).toBeVisible();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS + 1);
  await expect(page.getByTestId('rail-row').first()).toHaveAttribute('data-origin', 'saved');
  await expect(page.getByTestId('edited-marker')).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS + 1);

  // Filters: Saved shows the one entry; Factory shows Init and the other factory Patches, Init first.
  await page.getByTestId('rail-filter-saved').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(1);
  await page.getByTestId('rail-filter-factory').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS);
  await expect(page.getByTestId('rail-row').first()).toHaveAttribute('data-id', 'factory:init');
  await page.getByTestId('rail-filter-all').click();

  // Loading the factory Patch, then → steps to the next row (the older rows are below).
  await page.getByTestId('rail-row').nth(1).getByTestId('rail-load').click();
  await expect(page.getByTestId('rail-row').nth(1)).toHaveClass(/current/);
  // A click hands focus back so keys play notes and shortcuts work.
  await expect.poll(() => page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('rail-row').first()).toHaveClass(/current/);

  // Favourite star and rename in place.
  const first = page.getByTestId('rail-row').first();
  await first.getByTestId('rail-favourite').click();
  await first.getByTestId('rail-rename').click();
  await page.getByTestId('rail-rename-input').fill('My sound');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('rail-row').first()).toContainText('My sound');
  await page.getByTestId('rail-filter-favourites').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(1);

  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-storage').click();
  await expect(page.getByTestId('settings-persistence')).not.toBeEmpty();
});

// A share fragment built independently of the app's codec: deflate-raw plus base64url of the bare Patch JSON.
async function shareFragment(name: string): Promise<string> {
  const init = JSON.parse(readFileSync(fileURLToPath(new URL('../../content/factory/init.json', import.meta.url)), 'utf8')) as { patch: Record<string, unknown> };
  const json = JSON.stringify({ ...init.patch, name, tempo: 97 });
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return `p1.${Buffer.from(await new Response(stream).arrayBuffer()).toString('base64url')}`;
}

test('Share: a link clears its fragment, loads the Patch with a banner, stores nothing until Save, and a bad link changes nothing', async ({ page }) => {
  await page.goto(`/#${await shareFragment('Moon squirrels')}`);
  await expect(page.getByTestId('shared-banner')).toContainText('Moon squirrels');
  await expect(page.getByTestId('patch-name')).toHaveText('Moon squirrels');
  expect(await page.evaluate(() => window.location.hash)).toBe('');
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS); // nothing stored yet

  await page.getByTestId('shared-save').click();
  await expect(page.getByTestId('shared-banner')).toHaveCount(0);
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS + 1);
  await expect(page.getByTestId('rail-row').first()).toHaveAttribute('data-origin', 'imported');

  // The same link again selects the existing entry instead of making a second one.
  await page.goto('/');
  await page.goto(`/#${await shareFragment('Moon squirrels')}`);
  await page.getByTestId('shared-save').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS + 1);

  // A malformed link shows a message and loads nothing.
  const before = await page.getByTestId('patch-name').textContent();
  await page.goto('/#p1.not-a-patch');
  await expect(page.getByTestId('shared-banner')).toHaveCount(0);
  await expect(page.getByTestId('toast').first()).toBeVisible();
  await expect(page.getByTestId('patch-name')).toHaveText(before!);
  expect(await page.evaluate(() => window.location.hash)).toBe('');
});

test('Import and export: a Patch file imports with a summary, the Share dialog offers one provenance toggle, and a backup downloads', async ({ page }) => {
  await page.goto('/');
  const init = JSON.parse(readFileSync(fileURLToPath(new URL('../../content/factory/init.json', import.meta.url)), 'utf8')) as { patch: Record<string, unknown> };
  const file = (name: string, body: unknown) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(body)) });
  await page.getByTestId('rail-import-file').setInputFiles([file('good.json', { ...init.patch, name: 'Imported one', tempo: 91 })]);
  await expect(page.getByTestId('import-summary-text')).toHaveText('1 imported, 0 already present, 0 rejected');
  await expect(page.getByTestId('patch-name')).toHaveText('Imported one');

  await page.getByTestId('rail-import-file').setInputFiles([file('again.json', { ...init.patch, name: 'Other name', tempo: 91 }), file('bad.json', { nope: true })]);
  await expect(page.getByTestId('import-summary-text')).toHaveText('0 imported, 1 already present, 1 rejected');
  await expect(page.getByTestId('import-rejections')).toContainText('bad.json');

  await page.getByTestId('share').click();
  await expect(page.getByTestId('share-provenance')).not.toBeChecked();
  await expect(page.getByTestId('share-link')).toHaveValue(/#p1\./);
  const [backup] = await Promise.all([page.waitForEvent('download'), page.getByTestId('rail-export').click()]);
  expect(backup.suggestedFilename()).toBe('otomancer-library.json');
});

test('Morph: engage, pick B from the rail, the editor is read-only with undo paused, move the position, Capture to the Library, and undo the Capture', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  // A second sound to morph towards: Init with its cutoff turned down, saved.
  const cutoff = page.locator('[data-param="filter.cutoff"] input[type="range"]');
  await cutoff.focus();
  await page.keyboard.press('Home');
  await page.getByTestId('save').click();
  await expect(page.getByTestId('rail-row')).toHaveCount(FACTORY_ROWS + 1);

  await page.getByTestId('tab-morph').click();
  await expect(page.getByTestId('rail-use-b')).toHaveCount(0); // not while Morph is off
  await page.getByTestId('morph-engage').click();
  await expect(page.getByTestId('morph-banner')).toBeVisible();
  await expect(page.getByTestId('morph-indicator')).toContainText('0 %');
  await expect(page.getByTestId('undo')).toBeDisabled();
  await expect(page.getByTestId('morph-capture')).toBeDisabled(); // no B yet

  // B is the factory Init; the saved sound is A.
  await page.locator('[data-testid="rail-row"][data-id="factory:init"]').getByTestId('rail-use-b').click();
  await expect(page.getByTestId('morph-b')).toContainText('Init');
  await expect(page.getByTestId('morph-glide')).toContainText('1'); // only the cutoff differs
  await expect(page.getByTestId('morph-pattern')).toContainText('same');

  // Loading another Patch is refused while Morph is engaged.
  await page.locator('[data-testid="rail-row"][data-id="factory:init"]').getByTestId('rail-load').click();
  await expect(page.getByTestId('toast').filter({ hasText: 'Leave or Capture Morph first' })).toHaveCount(1);

  // The editor shows the blended value and cannot be edited.
  await page.getByTestId('tab-edit').click();
  await expect(cutoff).toBeDisabled();
  await page.getByTestId('tab-morph').click();
  const position = page.getByTestId('morph-position');
  await position.fill('1');
  await expect(page.getByTestId('morph-indicator')).toContainText('100 %');
  await page.getByTestId('tab-edit').click();
  await expect(page.getByTestId('value-filter.cutoff')).toHaveText(/^12[,.\s\u202f]?000/); // B's cutoff, heard at the end of the sweep
  await page.getByTestId('tab-morph').click();

  await page.getByTestId('morph-capture').click();
  await expect(page.getByTestId('morph-indicator')).toHaveCount(0);
  await expect(page.getByTestId('morph-banner')).toHaveCount(0);
  await expect(page.locator('[data-testid="rail-row"][data-origin="capture"]')).toHaveCount(1);
  await expect(page.getByTestId('undo')).toBeEnabled();
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('morph-indicator')).toHaveCount(0); // undoing does not re-engage Morph
  await page.getByTestId('tab-edit').click();
  await expect(cutoff).toBeEnabled();
});

// A provider API stand-in: answers the token-free model-list call, preflight included, with the status asked for.
async function stubProvider(page: Page, status: number, body: unknown) {
  await page.route('https://api.openai.com/**', (route) =>
    route.fulfill({
      status: route.request().method() === 'OPTIONS' ? 204 : status,
      headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' },
      body: route.request().method() === 'OPTIONS' ? '' : JSON.stringify(body),
    }),
  );
}

test('Providers: without a key a banner offers Add key; a key is tested on save, masked, remembered or session-only, and forgotten', async ({ page }) => {
  await stubProvider(page, 200, { data: [{ id: 'gpt-6.2-sol' }] });
  await page.goto('/');
  await engineReady(page);
  await expect(page.getByTestId('no-key-banner')).toBeVisible();
  await page.getByTestId('add-key').click();
  await expect(page.getByTestId('providers-section')).toBeVisible();
  await expect(page.getByTestId('disclosure-openai')).toContainText('sent only to OpenAI');

  const secret = 'sk-test-SECRET-9876';
  await page.getByTestId('key-input-openai').fill(secret);
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('key-result-openai')).toHaveAttribute('data-kind', 'ok');
  await expect(page.getByTestId('key-result-openai')).toContainText('gpt-6.2-sol');
  await expect(page.getByTestId('key-mask-openai')).toContainText('••••9876');
  await expect(page.getByTestId('key-mask-openai')).not.toContainText('SECRET');
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0);
  // Remembered on this device by default: localStorage, in its own object, never in the settings object.
  const stored = await page.evaluate(() => ({ keys: localStorage.getItem('otomancer.keys'), settings: localStorage.getItem('otomancer.settings'), session: sessionStorage.getItem('otomancer.keys') }));
  expect(stored.keys).toContain(secret);
  expect(stored.settings ?? '').not.toContain(secret);
  expect(stored.session).toBeNull();
  await page.reload();
  await engineReady(page);
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0);

  // Forget all, then a session-only key: sessionStorage only.
  await page.getByTestId('settings').click();
  await page.getByTestId('keys-forget-all').click();
  await expect(page.getByTestId('no-key-banner')).toBeVisible();
  await page.getByTestId('key-remember-openai').uncheck();
  await page.getByTestId('key-input-openai').fill(secret);
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('key-mask-openai')).toBeVisible();
  const session = await page.evaluate(() => ({ local: localStorage.getItem('otomancer.keys'), session: sessionStorage.getItem('otomancer.keys') }));
  expect(session.local).toBeNull();
  expect(session.session).toContain(secret);
  await page.getByTestId('key-forget-openai').click();
  await expect(page.getByTestId('no-key-banner')).toBeVisible();
});

test('Providers: a rejected key is reported, the model field takes any id and labels it untested, and Privacy explains what leaves the browser', async ({ page }) => {
  await stubProvider(page, 401, { error: { message: 'bad' } });
  await page.goto('/');
  await page.getByTestId('add-key').click();
  await page.getByTestId('key-input-openai').fill('sk-nope-1111');
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('key-result-openai')).toHaveAttribute('data-kind', 'rejected');

  await expect(page.getByTestId('model-tag-openai')).toHaveText('Curated');
  await page.getByTestId('model-openai').fill('some-new-model');
  await page.getByTestId('model-openai').blur();
  await expect(page.getByTestId('model-tag-openai')).toHaveText('untested');
  await page.reload();
  await page.getByTestId('add-key').or(page.getByTestId('settings')).first().click();
  await expect(page.getByTestId('model-openai')).toHaveValue('some-new-model');

  await page.getByTestId('disclosure-details-openai').click();
  await expect(page.getByTestId('privacy-section')).toContainText('no analytics');
});

// A Generation with the mock adapter at the network seam. The shipped bundle has no mock switch (it would be a test hook
// in production), so the "mock adapter" here is the provider endpoint itself, answered from a scripted Server-Sent
// Events stream. Everything above `fetch` is the code that ships, under the production CSP.
test('a Generation: the Prompt streams into a card, the sound loads as one undo step, and audio never stops', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`console: ${m.text()}`);
  });
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const events = [
    { type: 'response.created' },
    ...(answer.match(/[\s\S]{1,200}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 4480, output_tokens: 1118, input_tokens_details: { cached_tokens: 4460 } } } },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const secret = 'sk-e2e-GENERATION-4321';
  const calls: { url: string; authorization: string | undefined; body: string }[] = [];
  await page.addInitScript((key) => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: key } })), secret);
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    calls.push({ url: route.request().url(), authorization: route.request().headers().authorization, body: route.request().postData() ?? '' });
    await new Promise((r) => setTimeout(r, 2500)); // the call is in flight while the player plays
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
  });

  await page.goto('/');
  await engineReady(page);
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0);
  await expect(page.getByTestId('patch-name')).toHaveText('Init');

  // Enter focuses the composer; Enter there sends. Esc leaves the box, so keys play notes again.
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('prompt-composer')).toBeFocused();
  await page.keyboard.type('glassy rain');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('turn-text')).toHaveText('glassy rain');
  await expect(page.getByTestId('progress-label')).toContainText('engine 0/83');
  await page.keyboard.press('Escape');

  // The visualizations read the engine's output through an analyser: silent now, and moving with the note below.
  const level = async () => Number((await page.getByTestId('level-meter').getAttribute('data-level')) ?? Number.NaN); // NaN until a frame is drawn
  await expect(page.getByTestId('scope')).toBeVisible();
  await expect(page.getByTestId('spectrum')).toBeVisible();
  await expect.poll(level).toBe(-60);
  const meter = page.getByTestId('level-meter');
  await expect(meter).toHaveAttribute('aria-valuetext', '-60 dB');
  // A silent meter rewrites nothing, so a screen reader is not flooded.
  const writes = await meter.evaluate(
    (el) =>
      new Promise<number>((resolve) => {
        let count = 0;
        const observer = new MutationObserver((records) => (count += records.length));
        observer.observe(el, { attributes: true, attributeFilter: ['aria-valuenow', 'aria-valuetext'] });
        setTimeout(() => (observer.disconnect(), resolve(count)), 500);
      }),
  );
  expect(writes).toBe(0);

  // While the call is in flight the engine keeps sounding: a held note stays audible.
  await page.keyboard.down('KeyZ');
  await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(-40);
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(1);
  await expect.poll(() => numberAttr(page, 'data-peak')).toBeGreaterThan(0.05);
  await expect(engine(page)).toHaveAttribute('data-status', 'ready');
  await expect(page.getByTestId('patch-name')).toHaveText('Init'); // nothing is applied until the Variation is complete

  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  await expect(page.getByTestId('card-macros')).toHaveText('Shimmer · Drizzle · Thaw · Hush');
  await expect(page.getByTestId('card-osc-a')).toHaveText('glass');
  await expect(page.getByTestId('card-pattern')).toContainText('off');
  await expect(page.getByTestId('explanation')).toContainText('glassy tables');
  await expect(page.getByTestId('patch-name')).toHaveText('Glass Rain');
  await expect(engine(page)).toHaveAttribute('data-status', 'ready');
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1); // the held note never stopped
  await page.keyboard.up('KeyZ');
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);

  // The result is a History entry with the Prompt, and applying it was one undo step.
  await page.getByTestId('rail-search').fill('glassy rain');
  await expect(page.locator('[data-testid="rail-row"][data-origin="variation"]')).toContainText('Glass Rain');
  // The card and the Library row of one Patch carry the same procedural cover, drawn under the CSP.
  const cover = await page.getByTestId('variation-card').getByTestId('cover').innerHTML();
  expect(cover).toContain('<path');
  const thumbnail = page.locator('[data-testid="rail-row"][data-origin="variation"]').getByTestId('cover');
  expect(await thumbnail.innerHTML()).toBe(cover);
  // Both show the whole 100 x 40 drawing: a box of another shape would crop the disc.
  for (const shown of [thumbnail, page.getByTestId('variation-card').getByTestId('cover')]) {
    const box = (await shown.boundingBox())!;
    expect(box.width / box.height).toBeCloseTo(2.5, 1);
  }
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Init');
  await expect(page.getByTestId('undo')).toBeDisabled();

  // One call, to OpenAI, with the key in the header only.
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe('https://api.openai.com/v1/responses');
  expect(calls[0]!.authorization).toBe(`Bearer ${secret}`);
  expect(calls[0]!.url + calls[0]!.body).not.toContain(secret);
  expect(JSON.parse(calls[0]!.body).text.format.strict).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
  expect(problems).toEqual([]);
});

test('Variations: three cards in direction order, one failed with its class (auth: no Retry, a link to Settings), a click auditions another card with no extra undo step', async ({ page }) => {
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const sseFor = (name: string) => {
    const text = answer.replace('"Glass Rain"', JSON.stringify(name));
    const events = [
      ...(text.match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
    ];
    return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  };
  await page.addInitScript(() => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-e2e-VARIATIONS-1' } })));
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postData() ?? '';
    const sse = { 'content-type': 'text/event-stream' };
    if (body.includes('Interpret the request clearly differently from the literal reading along one axis: the sound source')) {
      return route.fulfill({ status: 401, headers: cors, body: '{}' });
    }
    if (body.includes('along one axis: movement')) return route.fulfill({ status: 200, headers: { ...cors, ...sse }, body: sseFor('Movement Three') });
    return route.fulfill({ status: 200, headers: { ...cors, ...sse }, body: sseFor('Faithful One') });
  });

  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('variations-count').selectOption('3');
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();

  await expect(page.getByTestId('variation-failed')).toHaveAttribute('data-failure', 'auth');
  const cards = page.locator('[data-testid="variation-card"]');
  await expect(cards).toHaveCount(2);
  await expect(page.locator('[data-testid="card-name"]')).toHaveText(['Faithful One', 'Movement Three']);
  await expect(page.getByTestId('turn')).toHaveAttribute('data-status', 'done');
  await expect(page.getByTestId('patch-name')).not.toHaveText('Init');

  // Auditioning another card makes it current; one undo goes back past the whole Generation.
  await cards.nth(1).click();
  await expect(page.getByTestId('patch-name')).toHaveText('Movement Three');
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Init');
  await expect(page.getByTestId('undo')).toBeDisabled();
});

// Refinement and Generation during Morph, at the same network seam: a Refinement answer carries the two declarations first.
test('Refine: the toggle names the current Patch, the Patch and its chain go out, the card lists before to after; during Morph the composer targets B', async ({ page }) => {
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const stream = (text: string) => {
    const events = [
      ...(text.match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
      { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
    ];
    return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  };
  const bodies: string[] = [];
  await page.addInitScript(() => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-e2e-REFINE-1' } })));
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postData() ?? '';
    bodies.push(body);
    const text = body.includes('Instruction: ') ? JSON.stringify({ changesMacros: false, changesPattern: false, ...JSON.parse(answer), name: 'Darker Rain' }) : answer;
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: stream(text) });
  });

  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Glass Rain');

  await expect(page.getByTestId('mode-refine')).toContainText('Refine "Glass Rain"');
  await page.getByTestId('mode-refine').click();
  await page.getByTestId('prompt-composer').fill('darker');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Darker Rain');
  await expect(page.getByTestId('turn-tag').last()).toContainText('Refine · Glass Rain');
  expect(bodies).toHaveLength(2);
  expect(bodies[1]).toContain('Original Prompt: glassy rain');
  expect(bodies[1]).toContain('Instruction: darker');
  await expect(page.getByTestId('changes').last()).toBeVisible();

  // During Morph the same composer generates B and never touches A.
  await page.getByTestId('tab-morph').click();
  await page.getByTestId('morph-engage').click();
  await expect(page.getByTestId('mode-new')).toHaveText('Generate B');
  await page.getByTestId('mode-new').click();
  await page.getByTestId('prompt-composer').fill('another one');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('morph-b')).toContainText('Glass Rain');
  await expect(page.getByTestId('turn-tag').last()).toHaveText('Generate B');
  await expect(page.getByTestId('undo')).toBeDisabled();
});

test('Anthropic: a Generation from the browser carries the browser-direct header and the structured-output field', async ({ page }) => {
  const arrays = JSON.parse(readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8'));
  // The same answer in the `fixed` shape: `mod0..mod5` and `macro0..macro3`.
  const { mod, ...engineRest } = arrays.engine;
  const keyed = (prefix: string, items: unknown[]) => Object.fromEntries(items.map((item, i) => [`${prefix}${i}`, item]));
  const answer = JSON.stringify({ ...arrays, engine: { ...engineRest, ...keyed('mod', mod) }, macros: keyed('macro', arrays.macros) });
  const events = [
    { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } },
    ...(answer.match(/[\s\S]{1,200}/g) ?? []).map((text) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } })),
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1000 } },
    { type: 'message_stop' },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  const secret = 'sk-ant-e2e-SECRET-1234';
  const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
  await page.addInitScript((key) => {
    localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { anthropic: key } }));
    localStorage.setItem('otomancer.settings', JSON.stringify({ version: 1, provider: 'anthropic' }));
    const violations: string[] = [];
    (window as unknown as { __csp: string[] }).__csp = violations;
    document.addEventListener('securitypolicyviolation', (e) => violations.push(e.violatedDirective));
  }, secret);
  await page.route('https://api.anthropic.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    calls.push({ url: route.request().url(), headers: route.request().headers(), body: route.request().postData() ?? '' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
  });

  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Glass Rain');

  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).toBe('https://api.anthropic.com/v1/messages');
  expect(calls[0]!.headers).toMatchObject({ 'x-api-key': secret, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' });
  expect(calls[0]!.url + calls[0]!.body).not.toContain(secret);
  expect(JSON.parse(calls[0]!.body).output_config.format.type).toBe('json_schema');
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

// Saved endpoints (ticket 24), at the network seam: a local runtime, and OpenRouter's PKCE flow. Neither server exists
// here; Chrome's permission prompt is not exercised, since the preview itself is served from loopback.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
const json = (body: unknown) => ({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('a local endpoint: the notice and disclosure, origin help when it cannot be reached, the model menu, and a Generation', async ({ page }) => {
  const arrays = JSON.parse(readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8'));
  const mapped = llmToPatch(definition, arrays, 'arrays');
  if (!mapped.ok) throw new Error('the fixture does not map');
  const answer = JSON.stringify(patchToLlm(definition, mapped.patch, 'fixed', mapped.explanation));
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  const sse = `${(answer.match(/[\s\S]{1,200}/g) ?? []).map((content) => chunk({ content })).join('')}${chunk({}, 'stop')}data: [DONE]\n\n`;
  let up = false;
  const bodies: { model: string; response_format: { type: string } }[] = [];
  await page.route('http://localhost:11434/**', async (route) => {
    if (!up) return route.abort('connectionrefused');
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (route.request().url().endsWith('/v1/models')) return route.fulfill(json({ data: [{ id: 'qwen3:8b' }, { id: 'gemma4' }] }));
    bodies.push(JSON.parse(route.request().postData() ?? '{}'));
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: sse });
  });

  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('endpoint-preset').selectOption('ollama');
  await page.getByTestId('endpoint-add').click();
  await expect(page.getByTestId('endpoint-url-ollama')).toHaveValue('http://localhost:11434/v1');
  await expect(page.getByTestId('loopback-notice-ollama')).toContainText('Chrome will ask');
  await expect(page.getByTestId('endpoint-disclosure-ollama')).toContainText('nothing leaves your machine');

  await page.getByTestId('endpoint-test-ollama').click();
  await expect(page.getByTestId('endpoint-result-ollama')).toHaveAttribute('data-kind', 'network');
  const origin = new URL(page.url()).origin;
  await expect(page.getByTestId('origin-help-ollama')).toContainText(`Environment="OLLAMA_ORIGINS=${origin}"`);
  await expect(page.getByTestId('origin-help-ollama')).toContainText(`launchctl setenv OLLAMA_ORIGINS "${origin}"`);
  await expect(page.getByTestId('copy-command').first()).toBeVisible();

  up = true;
  await page.getByTestId('endpoint-test-ollama').click();
  await expect(page.getByTestId('endpoint-result-ollama')).toContainText('2 models');
  await expect(page.getByTestId('endpoint-model-ollama')).toHaveValue('gemma4');
  await page.getByTestId('endpoint-models-ollama').selectOption('qwen3:8b');
  await page.getByTestId('provider-select').selectOption({ label: 'Ollama' });
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0);
  await page.getByTestId('settings-close').click();

  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('prompt-composer').press('Enter');
  await expect(page.getByTestId('patch-name')).toHaveText('Glass Rain');
  expect(bodies.map((b) => [b.model, b.response_format.type])).toEqual([['qwen3:8b', 'json_schema']]);
  expect(await page.evaluate(() => (window as unknown as { __csp: string[] }).__csp)).toEqual([]);
});

test('a saved endpoint that refuses for want of credit: the card shows what it said', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { 'endpoint:or@https://openrouter.ai': 'sk-or-e2e-1' } }));
    localStorage.setItem('otomancer.settings', JSON.stringify({ version: 1, provider: 'endpoint:or', endpoints: [{ id: 'endpoint:or', preset: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' }] }));
  });
  await page.route('https://openrouter.ai/**', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fulfill({ status: 204, headers: CORS })
      : route.fulfill({ status: 402, headers: CORS, body: JSON.stringify({ error: { message: 'Insufficient credits' } }) }),
  );
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('prompt-composer').press('Enter');
  await expect(page.getByTestId('failure-detail')).toContainText('Insufficient credits');
});

test('a session-only key does not follow its endpoint when another tab moves it to another server', async ({ page, context }) => {
  const sent: (string | undefined)[] = [];
  for (const host of ['a.example', 'b.example']) {
    await context.route(`https://${host}/**`, async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      sent.push(`${host} ${route.request().headers().authorization ?? 'no key'}`);
      return route.fulfill(json({ data: [{ id: 'm' }] }));
    });
  }
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('endpoint-preset').selectOption('custom');
  await page.getByTestId('endpoint-add-url').fill('https://a.example/v1');
  await page.getByTestId('endpoint-add').click();
  await page.getByTestId('endpoint-key-custom').fill('sk-SESSION-4444');
  await page.getByTestId('endpoint-remember-custom').uncheck();
  await page.getByTestId('endpoint-test-custom').click();
  await expect(page.getByTestId('endpoint-result-custom')).toHaveAttribute('data-kind', 'ok');

  const other = await context.newPage();
  await other.goto('/');
  await other.getByTestId('settings').click();
  await other.getByTestId('endpoint-url-custom').fill('https://b.example/v1');
  await other.getByTestId('endpoint-url-custom').blur();

  await expect(page.getByTestId('endpoint-url-custom')).toHaveValue('https://b.example/v1');
  await expect(page.getByTestId('endpoint-key-mask-custom')).toHaveCount(0);
  await page.getByTestId('endpoint-test-custom').click();
  await expect(page.getByTestId('endpoint-result-custom')).toHaveAttribute('data-kind', 'ok');
  expect(sent).toEqual(['a.example Bearer sk-SESSION-4444', 'b.example no key']);
});

/** OpenRouter's auth page (which sends straight back with a code), key exchange, key test and model list. */
async function stubOpenRouter(context: BrowserContext) {
  const seen = { challenge: '', verifier: '' };
  await context.route('https://openrouter.ai/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === '/auth') {
      seen.challenge = url.searchParams.get('code_challenge')!;
      const back = new URL(url.searchParams.get('callback_url')!);
      back.searchParams.set('code', 'e2e-code');
      back.searchParams.set('state', url.searchParams.get('state')!);
      expect(url.searchParams.get('limit')).toBe('5');
      return route.fulfill({ status: 200, contentType: 'text/html', body: `<meta http-equiv="refresh" content="0;url=${back.href.replaceAll('&', '&amp;')}">` });
    }
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    if (url.pathname === '/api/v1/auth/keys') {
      seen.verifier = (request.postDataJSON() as { code_verifier: string }).code_verifier;
      return route.fulfill(json({ key: 'sk-or-e2e-CONNECTED-7788' }));
    }
    if (url.pathname === '/api/v1/key') return route.fulfill(json({ data: { limit: 5, limit_remaining: 5 } }));
    return route.fulfill(json({ data: [{ id: 'openai/gpt-6.2-sol' }] }));
  });
  return seen;
}

async function addOpenRouter(page: Page) {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('endpoint-add').click();
}

async function expectConnected(page: Page, seen: { challenge: string; verifier: string }) {
  await expect(page.getByTestId('endpoint-key-mask-openrouter')).toContainText('••••7788');
  await expect(page.getByTestId('endpoint-result-openrouter')).toContainText('$5.00');
  expect(createHash('sha256').update(seen.verifier).digest('base64url')).toBe(seen.challenge);
}

test('Connect with OpenRouter: the popup comes back to the callback page, which hands over the code and closes', async ({ page, context }) => {
  const seen = await stubOpenRouter(context);
  await addOpenRouter(page);
  await page.evaluate(() => ((window as unknown as { __stayed: boolean }).__stayed = true));
  const popup = page.waitForEvent('popup');
  await page.getByTestId('openrouter-connect').click();
  const opened = await popup;
  if (!opened.isClosed()) await opened.waitForEvent('close');
  await expectConnected(page, seen);
  // The main tab was never reloaded.
  expect(await page.evaluate(() => (window as unknown as { __stayed?: boolean }).__stayed)).toBe(true);
});

test('Connect with OpenRouter with the popup blocked: a warning first, then the same tab there and back', async ({ page, context }) => {
  const seen = await stubOpenRouter(context);
  await page.addInitScript(() => (window.open = () => null));
  await addOpenRouter(page);
  await page.getByTestId('openrouter-connect').click();
  await expect(page.getByTestId('openrouter-blocked')).toContainText('are lost');
  expect(seen.challenge).toBe('');
  await page.getByTestId('openrouter-redirect').click();
  await expectConnected(page, seen);
  expect(new URL(page.url()).pathname).toBe('/');
});

test('Connect with OpenRouter in the same tab, then denied: back to the app, which says so', async ({ page, context }) => {
  await context.route('https://openrouter.ai/auth**', (route) => {
    const back = new URL(route.request().url()).searchParams.get('callback_url')!;
    return route.fulfill({ status: 200, contentType: 'text/html', body: `<meta http-equiv="refresh" content="0;url=${back}">` });
  });
  await page.addInitScript(() => (window.open = () => null));
  await addOpenRouter(page);
  await page.getByTestId('openrouter-connect').click();
  await page.getByTestId('openrouter-redirect').click();
  await expect(page.getByTestId('settings-panel')).toContainText('OpenRouter refused the authorization');
  expect(new URL(page.url()).pathname).toBe('/');
});

// Perform mode: the same state seen as an instrument.
test('switching mode while a held note and a Pattern run keeps them running, and keeps the typed Prompt', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} ${e.stack}`));
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('prompt-composer').fill('glass rain, half typed');
  await page.getByTestId('tab-pattern').click();
  await page.getByTestId('pattern-mode').selectOption('arp');
  await page.getByTestId('pattern-latch').click();
  await page.getByTestId('macro-knob-0').fill('0.7');
  await page.keyboard.down('z');
  await page.getByTestId('pattern-play').click();
  const sounding = async () => {
    await expect(page.getByTestId('pattern-indicator')).toBeVisible();
    await expect.poll(() => numberAttr(page, 'data-peak'), { timeout: 10_000 }).toBeGreaterThan(0.01);
  };
  await sounding();

  await page.keyboard.press('Minus');
  await expect(page.getByTestId('perform-mode')).toBeVisible();
  await expect(page.locator('[data-param]')).toHaveCount(0); // no parameter editor
  await sounding();
  await expect(page.getByTestId('pattern-mode')).toHaveValue('arp');
  await expect(page.getByTestId('pattern-latch')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('macro-knob-0')).toHaveValue('0.7');
  await page.keyboard.up('z');
  await sounding(); // latched

  await page.getByTestId('view-generate').click();
  await sounding();
  await expect(page.getByTestId('prompt-composer')).toHaveValue('glass rain, half typed');

  // Morph and its position, engaged in one mode, are the other's.
  await page.getByTestId('view-perform').click();
  await page.getByTestId('morph-toggle').click();
  await page.keyboard.press('Minus');
  await expect(page.getByTestId('morph-indicator')).toBeVisible();
  expect(problems).toEqual([]);
});

test('a note held with the pointer survives a mode switch and ends when the pointer lifts', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  const key = page.locator('[data-note="60"]');
  await key.scrollIntoViewIfNeeded();
  const box = (await key.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.85);
  await page.mouse.down();
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
  await page.keyboard.press('Minus');
  await expect(page.getByTestId('perform-mode')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await numberAttr(page, 'data-voices')).toBe(1);
  await page.mouse.up();
  await expect.poll(() => numberAttr(page, 'data-voices'), { timeout: 10_000 }).toBe(0);
});

test('Perform mode: the Prompt sheet generates pads A-D with the Explanation, keys type only while it is open, and the thread keeps the turn', async ({ page }) => {
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const longName = 'Glass Rain over an endless frozen lake at midnight, seen from very far away';
  const truncated = (e: Element) => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis';
  const events = [
    ...(answer.replace('"Glass Rain"', JSON.stringify(longName)).match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  await page.addInitScript(() => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-e2e-PERFORM-1' } })));
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
  });

  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  await page.keyboard.press('Enter');
  const prompt = page.getByTestId('prompt-composer');
  await expect(prompt).toBeFocused();
  await expect(page.getByTestId('keys-indicator')).toHaveAttribute('data-keys', 'typing');
  await expect(page.getByTestId('keyboard-focus')).toHaveAttribute('data-keys', 'typing'); // and beside the keyboard
  await page.keyboard.type('z-');
  await expect(prompt).toHaveValue('z-');
  expect(await numberAttr(page, 'data-voices')).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('prompt-sheet')).toHaveCount(0);
  await expect(page.getByTestId('keys-indicator')).toHaveAttribute('data-keys', 'notes');
  await page.keyboard.down('z');
  await expect.poll(() => numberAttr(page, 'data-voices')).toBe(1);
  await page.keyboard.up('z');

  // Reopened, the text is still there; on a control that is not a text field keys still do not play.
  await page.getByTestId('prompt-bar').click();
  await expect(prompt).toHaveValue('z-');
  await page.getByTestId('variations-count').selectOption('2');
  await expect(page.getByTestId('keys-indicator')).toHaveAttribute('data-keys', 'typing');
  await prompt.fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('pad-letter')).toHaveText(['A', 'B']);
  await expect(page.getByTestId('explanation')).not.toBeEmpty();
  await expect(page.getByTestId('patch-name')).toHaveText(longName);
  // A long pad name truncates, with the full one in a tooltip.
  const padName = page.getByTestId('card-name').first();
  await expect(padName).toHaveAttribute('title', longName);
  expect(await padName.evaluate(truncated)).toBe(true);
  // The second pad may still be streaming: while running it is not a button, and a click on it does nothing.
  await expect(page.locator('[data-testid="variation-card"]').nth(1)).toHaveAttribute('data-status', 'ok');
  await page.locator('[data-testid="variation-card"]').nth(1).click();
  await expect(page.locator('[data-testid="variation-card"]').nth(1)).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('sheet-close').click();

  // "describe B…" in Morph's picker generates into B and leaves A alone.
  await page.getByTestId('morph-toggle').click();
  await page.getByTestId('morph-pad-b').click();
  await page.getByTestId('morph-describe').fill('another one');
  await page.getByTestId('morph-generate').click();
  await expect(page.getByTestId('morph-pad-b')).toContainText('Glass Rain');
  for (const pad of ['morph-pad-a', 'morph-pad-b']) {
    await expect(page.getByTestId(pad)).toHaveAttribute('title', longName);
    expect(await page.getByTestId(pad).locator('span').evaluate(truncated)).toBe(true);
  }

  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('turn-text')).toHaveText(['glassy rain', 'another one']);
});

test('Perform mode: Macros, large visualizations, Morph with its B picker, the Pattern strip, the large keyboard and the Library drawer', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await engineReady(page);
  const longName = 'WWWWWWWWWWWWWWWWWWWWWWWW'; // a Macro name holds 24 characters
  await page.getByTestId('macro-edit-0').click();
  await page.getByTestId('macro-rename').fill(longName);
  await page.getByTestId('view-perform').click();

  // Macros: large, long names truncated with the full one in a tooltip, Learn hidden without MIDI, no target editing.
  const name = page.getByTestId('macro-name-0');
  await expect(name).toHaveAttribute('title', longName);
  expect(await name.evaluate((e) => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis')).toBe(true);
  await expect(page.getByTestId('macro-edit-0')).toHaveCount(0);

  // The `large` size, in its real layout: the heights of the class, and a canvas drawn at the box's own resolution.
  const scope = page.getByTestId('scope');
  expect(await scope.evaluate((c) => c.clientHeight)).toBe(176);
  expect(await page.getByTestId('spectrum').evaluate((c) => c.clientHeight)).toBe(112);
  await expect.poll(() => scope.evaluate((c: HTMLCanvasElement) => c.width - Math.round(c.clientWidth * devicePixelRatio))).toBe(0);

  // Three octaves and a mod wheel.
  await expect(page.locator('[data-note]')).toHaveCount(37);
  await expect(page.getByTestId('mod-wheel')).toBeVisible();

  // The Pattern strip.
  await expect(page.getByTestId('pattern-root')).toHaveCount(0);
  await expect(page.getByTestId('pattern-chord')).toHaveCount(0);
  await expect(page.getByTestId('pattern-division')).toBeVisible();
  await expect(page.getByTestId('pattern-steps')).toBeVisible();

  // ◀ ▶ step through the Library; the drawer loads from it.
  await page.getByTestId('save').click();
  const saved = await page.getByTestId('patch-name').textContent();
  await page.getByTestId('next-patch').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Init');
  await page.getByTestId('previous-patch').click();
  await expect(page.getByTestId('patch-name')).toHaveText(saved!);
  await page.getByTestId('open-library').click();
  await page.getByTestId('library-drawer').locator('[data-testid="rail-row"][data-id="factory:init"]').getByTestId('rail-load').click();
  await expect(page.getByTestId('patch-name')).toHaveText('Init');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('library-drawer')).toHaveCount(0);

  // Morph: ON, B from the picker, the crossfader, then OFF keeps what is heard.
  await expect(page.getByTestId('morph-pad-b')).toBeDisabled();
  await page.getByTestId('morph-toggle').click();
  await page.getByTestId('morph-pad-b').click();
  await page.getByTestId('morph-picker').locator('[data-testid="morph-choice"][data-id="factory:init"]').click();
  await expect(page.getByTestId('morph-picker')).toHaveCount(0);
  await expect(page.getByTestId('morph-pad-b')).toContainText('Init');
  await page.getByTestId('morph-position').fill('0.5');
  await expect(page.getByTestId('morph-indicator')).toContainText('50 %');
  await page.getByTestId('morph-capture').click();
  await expect(page.getByTestId('patch-name')).toContainText('×');
  await expect(page.getByTestId('morph-toggle')).toHaveAttribute('aria-pressed', 'false');
  expect(problems).toEqual([]);
});

test('Perform mode: MIDI learn under each Macro, and CC 1 moves the on-screen mod wheel', async ({ page }) => {
  await installFakeMidi(page);
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  await page.getByTestId('midi-enable').click();
  for (let i = 0; i < 4; i++) await expect(page.getByTestId(`macro-learn-${i}`)).toBeVisible();
  await expect(page.getByTestId('morph-learn')).toBeVisible();
  await page.getByTestId('macro-learn-1').click();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('macro-learn-1')).toHaveAttribute('aria-pressed', 'false');
  await midi(page, 'plug', 'k1', 'Test Keys');
  await midi(page, 'send', 'k1', 0xb0, 1, 127);
  await expect(page.getByTestId('mod-wheel')).toHaveValue('1');
});

test('switching mode in the middle of a slider drag ends the gesture: it is one undo step', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('tab-pattern').click();
  await expect(page.getByTestId('undo')).toBeDisabled();
  const box = (await page.getByTestId('pattern-tempo').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2);
  await page.keyboard.press('Minus');
  await expect(page.getByTestId('perform-mode')).toBeVisible();
  await page.mouse.up();
  // The next edit is a step of its own: undoing it goes back to where the drag stopped, not to before it.
  const tempo = page.getByTestId('pattern-tempo');
  const dragged = await tempo.inputValue();
  await tempo.fill('60');
  await page.getByTestId('undo').click();
  await expect(tempo).toHaveValue(dragged);
});

test('Perform mode: the four Macros are large knobs, turned by dragging up and down or with the arrows', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  const knob = page.getByTestId('macro-knob-0');
  const face = page.getByTestId('macro-face-0');
  const size = (await face.boundingBox())!;
  expect(size.width).toBeGreaterThanOrEqual(96);
  expect(Math.abs(size.width - size.height)).toBeLessThan(1);
  await page.mouse.move(size.x + size.width / 2, size.y + size.height * 0.8);
  await page.mouse.down();
  await page.mouse.move(size.x + size.width / 2, size.y + size.height * 0.2, { steps: 4 });
  await page.mouse.up();
  const value = Number(await knob.inputValue());
  expect(value).toBeGreaterThan(0.6);
  // A dragged control gives up focus (docs/input.md) in a 0 ms timer the release queues. Let that timer run first (timers
  // fire in the order they were queued): a blur landing after `focus()` sends the arrow to the octave, not the knob.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 0)));
  await knob.focus();
  await page.keyboard.press('ArrowUp');
  expect(Number(await knob.inputValue())).toBeGreaterThan(value);
});

test('Perform mode: a Macro knob turns when the drag starts anywhere on its face, the needle included', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  const knob = page.getByTestId('macro-knob-0');
  const size = (await page.getByTestId('macro-face-0').boundingBox())!;
  // The needle stands on the knob's centre line from its middle up: the press there must reach the control under it.
  await page.mouse.move(size.x + size.width / 2, size.y + size.height / 2);
  await page.mouse.down();
  await page.mouse.move(size.x + size.width / 2, size.y + size.height * 0.1, { steps: 4 });
  await page.mouse.up();
  expect(Number(await knob.inputValue())).toBeGreaterThan(0.7);
});

// One Variation is refused and the others are held back, so every state of a pad can be seen.
async function stubSlowVariations(page: Page, release: Promise<void>) {
  const answer = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const events = [
    ...(answer.match(/[\s\S]{1,300}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 10, output_tokens: 10, input_tokens_details: { cached_tokens: 0 } } } },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  await page.addInitScript(() => localStorage.setItem('otomancer.keys', JSON.stringify({ version: 1, keys: { openai: 'sk-e2e-PADS-1' } })));
  await page.route('https://api.openai.com/**', async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const body = route.request().postData() ?? '';
    if (body.includes('along one axis: the sound source') || body.includes('refused B')) return route.fulfill({ status: 401, headers: cors, body: '{}' });
    await release;
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/event-stream' }, body: sse });
  });
}

test('Perform mode: streaming and failed pads are lettered too', async ({ page }) => {
  let answer = () => {};
  await stubSlowVariations(page, new Promise<void>((r) => (answer = r)));
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  await page.getByTestId('prompt-bar').click();
  await page.getByTestId('variations-count').selectOption('3');
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('variation-failed')).toBeVisible();
  await expect(page.getByTestId('pad-letter')).toHaveText(['A', 'B', 'C']); // A and C streaming, B failed
  answer();
  await expect(page.getByTestId('card-name')).toHaveCount(2);
  await expect(page.getByTestId('pad-letter')).toHaveText(['A', 'B', 'C']);
});

test('Perform mode: a failed "describe B…" shows in the Morph block with Retry, and a missing key says why Generate is off', async ({ page }) => {
  await page.goto('/');
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  await page.getByTestId('morph-toggle').click();
  await page.getByTestId('morph-pad-b').click();
  await page.getByTestId('morph-describe').fill('anything');
  await expect(page.getByTestId('morph-generate')).toBeDisabled();
  await expect(page.getByTestId('morph-off-reason')).toContainText('key');

  await stubSlowVariations(page, Promise.resolve());
  await page.reload();
  await engineReady(page);
  await page.getByTestId('view-perform').click();
  await page.getByTestId('morph-toggle').click();
  await page.getByTestId('morph-pad-b').click();
  await expect(page.getByTestId('morph-off-reason')).toHaveCount(0);
  await page.getByTestId('morph-describe').fill('refused B');
  await page.getByTestId('morph-generate').click();
  const block = page.getByTestId('morph-block');
  await expect(block.getByTestId('variation-failed')).toHaveAttribute('data-failure', 'auth');
  await expect(block.getByTestId('variation-retry')).toBeEnabled();
  await expect(block.getByTestId('turn-retry')).toBeVisible();
});
