import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The Plugin window's page (docs/plugin-window.md), built by `build:plugin-ui`, with a stand-in for what the helper
// process gives it: the bridge to the instance and the request for the keyboard.

interface Stub {
  sent: { t: string; op?: string; store?: string; name?: string; value?: { id: string } | number; id?: number; data?: string }[];
  keyboard: boolean[];
  /** The Library files the stand-in "disk" holds, and the names of damaged ones it reports. */
  entries: Record<string, unknown>;
  damaged: string[];
  /** The settings file the stand-in instance holds (null: none yet). */
  settings: Record<string, unknown> | null;
}

async function open(page: Page, damaged: string[] = [], undo: string | null = null, patchJson: string | null = null, morph: { json: string; position: number } | null = null, settings: Record<string, unknown> | null = null): Promise<void> {
  await page.addInitScript(({ damagedFiles, undoText, held, morphHeld, settingsHeld }) => {
    const w = window as unknown as { stub: Stub; otomancerSend(line: string): void; otomancerKeyboard(typing: boolean): void; otomancerReceive(line: string): void };
    w.stub = { sent: [], keyboard: [], entries: {}, damaged: damagedFiles, settings: settingsHeld };
    w.otomancerKeyboard = (typing) => void w.stub.keyboard.push(typing);
    w.otomancerSend = (line) => {
      const message = JSON.parse(line) as { t: string };
      w.stub.sent.push(message);
      // Capture: the instance has no engine here, so it answers that nothing was captured.
      if (message.t === 'capture') setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'captured', ok: false })));
      if (message.t === 'hello') setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'state', json: held, macros: [0, 0, 0, 0], morphPosition: morphHeld?.position ?? 0, ...(morphHeld ? { morph: { engaged: true, json: morphHeld.json } } : {}), ...(undoText === null ? {} : { undo: undoText }) })));
      // The settings file, as the instance answers for it (plugin/src/ui_bridge.cpp): `get` and the whole object by `put`.
      if (message.t === 'settings') {
        const request = message as unknown as { id: number; op: string; value?: Record<string, unknown> };
        if (request.op === 'put') w.stub.settings = request.value!;
        setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'settingsResult', id: request.id, ok: true, value: w.stub.settings })));
      }
      // The Library on disk, as the instance answers for it (plugin/src/ui_bridge.cpp).
      if (message.t === 'library') {
        const request = message as unknown as { id: number; op: string; store?: string; value?: { id: string }; key?: string; name?: string };
        const answer = (extra: object) => setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'libraryResult', id: request.id, ok: true, ...extra })));
        if (request.op === 'getAll') answer({ done: true, items: request.store === 'entries' ? Object.values(w.stub.entries) : [], damaged: w.stub.damaged });
        else if (request.op === 'put' && request.store === 'entries') (w.stub.entries[request.value!.id] = request.value, answer({}));
        else if (request.op === 'getFavourites') answer({ value: null });
        else if (request.op === 'export') answer({ value: `/home/me/Downloads/${request.name}` });
        else answer({});
      }
    };
  }, { damagedFiles: damaged, undoText: undo, held: patchJson, morphHeld: morph, settingsHeld: settings });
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

/** A Factory Patch with another tempo, so that it is a new sound and not one the Library already has. */
const factoryPatch = (file: string): { name: string; tempo: number } => {
  const { patch } = JSON.parse(readFileSync(fileURLToPath(new URL(`../../content/factory/${file}`, import.meta.url)), 'utf8')) as { patch: { tempo: number; name: string } };
  return { ...patch, tempo: patch.tempo === 91 ? 92 : 91 };
};

test('the Library is the instance\'s files: an import is written through the bridge, and an export is a file the Plugin saves', async ({ page }) => {
  await open(page);
  await page.getByTestId('open-library').click();
  await page.getByTestId('rail-import-file').setInputFiles({ name: 'moon.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(factoryPatch('breathing-vault.json'))) });
  await expect(page.getByTestId('import-summary-text')).toContainText('1');
  const puts = async () => (await stub(page)).sent.filter((m) => m.t === 'library' && m.op === 'put' && m.store === 'entries');
  await expect.poll(async () => (await puts()).length).toBe(1);
  expect(Object.keys((await stub(page)).entries)).toHaveLength(1);
  await page.getByTestId('rail-export').click();
  await expect(page.getByTestId('toast')).toContainText('/home/me/Downloads/otomancer-library.json');
  expect((await stub(page)).sent.some((m) => m.op === 'export' && m.name === 'otomancer-library.json')).toBe(true);
});

test('a Library file the instance could not read is reported, and the Library still opens', async ({ page }) => {
  await open(page, ['broken.json']);
  await expect(page.getByTestId('library-skipped')).toContainText('broken.json');
  await page.getByTestId('library-skipped').getByRole('button').click();
  await expect(page.getByTestId('library-skipped')).toHaveCount(0);
});

test('a share link from the web app is pasted into the Library and opens as the Patch, with the same banner', async ({ page }) => {
  await open(page);
  const link = await page.evaluate(async (patch) => {
    const stream = new Blob([JSON.stringify(patch)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    return 'https://otomancer.app/#p1.' + btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  }, factoryPatch('cathedral-slash.json'));
  await page.getByTestId('open-library').click();
  await page.getByTestId('rail-open-link').fill(link);
  await page.getByTestId('rail-open-link-go').click();
  await expect(page.getByTestId('shared-banner')).toBeVisible();
  await page.getByTestId('rail-open-link').fill('not a link');
  await page.getByTestId('rail-open-link-go').click();
  await expect(page.getByTestId('toast').last()).toBeVisible();
  await page.getByTestId('shared-save').click();
  await expect.poll(async () => Object.keys((await stub(page)).entries).length).toBe(1);
});

const cutoffValue = (page: Page) => page.getByTestId('value-filter.cutoff');
async function editCutoff(page: Page): Promise<void> {
  const cutoff = page.locator('[data-param="filter.cutoff"] input[type="range"]');
  await cutoff.focus();
  await page.keyboard.press('Home');
  await expect(cutoffValue(page)).toHaveText(/^20 Hz$/);
}

test('Generate mode has the editor and the Library, and no Prompt or Generation thread', async ({ page }) => {
  await open(page);
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('design-panel')).toBeVisible();
  await expect(page.getByTestId('rail-search')).toBeVisible();
  for (const id of ['thread', 'composer', 'share']) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.locator('[data-param]')).toHaveCount(83);
  await page.getByTestId('tab-pattern').click();
  await expect(page.getByTestId('tab-edit')).toBeVisible();
  await page.getByTestId('view-perform').click();
  await expect(page.getByTestId('perform-mode')).toBeVisible();
});

test('Generate mode fits the minimum window width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await open(page);
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('design-panel')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
});

test('editing a parameter sounds at once, the instance gets the edited Patch when the edit ends, and saving makes a Library entry', async ({ page }) => {
  await open(page);
  await page.getByTestId('view-generate').click();
  await editCutoff(page);
  await expect(page.getByTestId('edited-marker')).toBeVisible();
  const sent = async () => (await stub(page)).sent;
  expect((await sent()).filter((m) => m.t === 'param').length).toBeGreaterThan(0);
  await expect.poll(async () => (await sent()).filter((m) => m.t === 'loadPatch').length).toBeGreaterThan(0);
  const edited = (await sent()).filter((m) => m.t === 'loadPatch').at(-1) as unknown as { json: string };
  expect((JSON.parse(edited.json) as { engine: { filter: { cutoff: number } } }).engine.filter.cutoff).toBe(20);
  await page.getByTestId('save').click();
  await expect.poll(async () => Object.keys((await stub(page)).entries).length).toBe(1);
  await expect(page.getByTestId('edited-marker')).toHaveCount(0);
});

test('undo and redo work, and a new window on the same instance gets the stack back, as the instance kept it', async ({ page, context }) => {
  await open(page);
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('undo')).toBeDisabled();
  await editCutoff(page);
  await expect(page.getByTestId('undo')).toBeEnabled();
  await page.getByTestId('undo').click();
  await expect(cutoffValue(page)).toHaveText(/12,000 Hz/);
  await page.getByTestId('redo').click();
  await expect(cutoffValue(page)).toHaveText(/^20 Hz$/);
  const kept = (await stub(page)).sent.filter((m) => m.t === 'undo').at(-1)?.data;
  expect(typeof kept).toBe('string');
  // The window closes and opens again: the instance hands the text back, and holds the edited Patch.
  const second = await context.newPage();
  const held = (await stub(page)).sent.filter((m) => m.t === 'loadPatch').at(-1) as unknown as { json: string };
  await open(second, [], kept!, held.json);
  await second.getByTestId('view-generate').click();
  await expect(second.getByTestId('undo')).toBeEnabled();
  await expect(second.getByTestId('redo')).toBeDisabled();
  await second.getByTestId('undo').click();
  await expect(second.getByTestId('undo')).toBeDisabled();
  await expect(second.getByTestId('redo')).toBeEnabled();
});

test('an undo stack the instance hands back that is damaged is ignored', async ({ page }) => {
  await open(page, [], '{"v":1,"patches":"nope"');
  await expect(page.getByTestId('undo')).toBeDisabled();
});

const morphSent = async (page: Page) => (await stub(page)).sent.filter((m) => m.t.startsWith('morph') || m.t === 'capture' || (m.t === 'loadPatch' && (m as { slot?: number }).slot === 1));

test('Morph: engage, choose B from the Library, move the position, Capture asks the instance', async ({ page }) => {
  await open(page);
  await page.getByTestId('morph-toggle').click();
  await expect(page.getByTestId('morph-pad-b')).toBeEnabled();
  await page.getByTestId('morph-pad-b').click();
  // B comes from the Library: there is no Prompt to describe it with.
  await expect(page.getByTestId('morph-picker')).toBeVisible();
  for (const id of ['morph-describe', 'morph-generate', 'morph-off-reason']) await expect(page.getByTestId(id)).toHaveCount(0);
  await page.getByTestId('morph-choice').first().click();
  await expect(page.getByTestId('morph-position')).toBeEnabled();
  expect((await morphSent(page)).map((m) => m.t)).toEqual(['loadPatch', 'morphEngage', 'morphPosition']);
  await page.getByTestId('morph-position').fill('0.5');
  await expect(page.getByTestId('morph-percent')).toContainText('50');
  expect((await morphSent(page)).filter((m) => m.t === 'morphPosition').at(-1)).toMatchObject({ value: 0.5 });
  // The instance could not capture: the page says so, and stays engaged.
  await page.getByTestId('morph-capture').click();
  await expect(page.getByRole('alert')).toBeVisible();
  expect((await morphSent(page)).map((m) => m.t)).toContain('capture');
  await expect(page.getByTestId('morph-toggle')).toHaveAttribute('aria-pressed', 'true');
});

test('the Morph tab is in Generate mode, with the banner while Morph is engaged', async ({ page }) => {
  await open(page, [], null, null, { json: JSON.stringify(factoryPatch('cathedral-slash.json')), position: 0.4 });
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('morph-banner')).toBeVisible();
  await page.getByTestId('tab-morph').click();
  await expect(page.getByTestId('morph-position')).toBeVisible();
});

test('a project reopened mid-Morph shows the engaged Morph with B and the position, and sends nothing', async ({ page }) => {
  const b = factoryPatch('cathedral-slash.json');
  await open(page, [], null, null, { json: JSON.stringify(b), position: 0.4 });
  await expect(page.getByTestId('morph-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('morph-pad-b')).toContainText(b.name);
  await expect(page.getByTestId('morph-percent')).toContainText('40');
  await expect(page.getByTestId('morph-position')).toBeEnabled();
  expect(await morphSent(page)).toEqual([]);
});

test('the Morph block fits the minimum window width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await open(page, [], null, null, { json: JSON.stringify(factoryPatch('cathedral-slash.json')), position: 0.4 });
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="morph-block"] button, [data-testid="morph-block"] input')].filter((el) => el.getBoundingClientRect().right > innerWidth + 0.5).length,
  );
  expect(overflow).toBe(0);
});

// Settings and MIDI learn (docs/plugin-midi.md): the controller is heard by the instance; the window arms learn, takes the CC the
// instance reports and saves the bindings in the settings file.
const settingsOf = async (page: Page) => (await stub(page)).settings;
const tell = (page: Page, message: object) => page.evaluate((m) => (window as unknown as { otomancerReceive(line: string): void }).otomancerReceive(JSON.stringify(m)), message);

test('Settings in the Plugin have MIDI and Language only, and there is no tempo lock anywhere', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('pattern-tempo-lock')).toHaveCount(0);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await expect(page.locator('[data-testid^="settings-tab-"]')).toHaveCount(2);
  for (const tab of ['providers', 'privacy', 'storage']) await expect(page.getByTestId(`settings-tab-${tab}`)).toHaveCount(0);
  await expect(page.getByTestId('midi-settings')).toBeVisible(); // it opens on MIDI
  for (const id of ['midi-settings-enable', 'midi-device']) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId('midi-binding-0')).toContainText('16');
  await expect(page.getByTestId('midi-binding-4')).toContainText('20');
  await page.getByTestId('settings-close').click();
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('pattern-tempo-lock')).toHaveCount(0);
});

test('MIDI learn: Learn arms the instance, the CC it reports is bound and saved in the settings file', async ({ page }) => {
  await open(page);
  await page.getByTestId('macro-learn-1').click();
  await expect.poll(async () => (await stub(page)).sent.filter((m) => m.t === 'learn')).toEqual([{ t: 'learn', target: 1 }]);
  await tell(page, { t: 'learned', target: 1, cc: 64, reserved: true }); // reserved: explained, and still armed
  await expect(page.getByTestId('toast').last()).toBeVisible();
  await expect(page.getByTestId('macro-learn-1')).toHaveAttribute('aria-pressed', 'true');
  await tell(page, { t: 'learned', target: 1, cc: 40, reserved: false });
  await expect(page.getByTestId('macro-cc-1')).toContainText('40');
  await expect.poll(() => settingsOf(page)).toMatchObject({ version: 1, midiBindings: [16, 40, 18, 19, 20] });
  // The Morph position has its own Learn, and a CC that was bound elsewhere moves.
  await page.getByTestId('morph-learn').click();
  await tell(page, { t: 'learned', target: 4, cc: 16, reserved: false });
  await expect.poll(() => settingsOf(page)).toMatchObject({ midiBindings: [null, 40, 18, 19, 16] });
  // Cancelling tells the instance.
  await page.getByTestId('macro-learn-2').click();
  await page.getByTestId('macro-learn-2').click();
  await expect.poll(async () => (await stub(page)).sent.filter((m) => m.t === 'learn').at(-1)).toEqual({ t: 'learn', target: null });
});

test('bindings saved by another instance are shown, and clearing or resetting is saved', async ({ page }) => {
  await open(page, [], null, null, null, { version: 1, midiBindings: [30, null, null, null, null] });
  await expect(page.getByTestId('macro-cc-0')).toContainText('30');
  await expect(page.getByTestId('macro-cc-1')).toHaveCount(0);
  await tell(page, { t: 'settingsChanged', value: { version: 1, midiBindings: [null, 31, null, null, null] } });
  await expect(page.getByTestId('macro-cc-1')).toContainText('31');
  await expect(page.getByTestId('macro-cc-0')).toHaveCount(0);
  await page.getByTestId('settings').click();
  await page.getByTestId('midi-clear-1').click();
  await expect.poll(() => settingsOf(page)).toMatchObject({ midiBindings: [null, null, null, null, null] });
  await page.getByTestId('midi-reset').click();
  await expect.poll(() => settingsOf(page)).toMatchObject({ midiBindings: [16, 17, 18, 19, 20] });
});

test('the language is a setting of the machine: choosing one saves it, and one saved by another instance is followed', async ({ page }) => {
  await open(page);
  await page.getByTestId('settings').click();
  await page.getByTestId('settings-tab-language').click();
  await page.getByTestId('language-select').selectOption('it');
  await expect.poll(() => settingsOf(page)).toMatchObject({ language: 'it' });
  await tell(page, { t: 'settingsChanged', value: { version: 1, language: 'de' } });
  await expect(page.getByTestId('language-select')).toHaveValue('de');
  // Followed, not written back: the file still says what the other instance saved.
  expect(await settingsOf(page)).toMatchObject({ language: 'it' });
});

test('the Settings fit the minimum window width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await open(page);
  await page.getByTestId('settings').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
});
