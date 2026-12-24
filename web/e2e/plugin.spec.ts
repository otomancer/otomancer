import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The Plugin window's page (docs/plugin-window.md), built by `build:plugin-ui`, with a stand-in for what the helper
// process gives it: the bridge to the instance and the request for the keyboard.

interface Stub {
  sent: { t: string; op?: string; store?: string; name?: string; value?: { id: string } | number | string; id?: number; data?: string | null }[];
  keyboard: boolean[];
  /** The Library files the stand-in "disk" holds, and the names of damaged ones it reports. */
  entries: Record<string, unknown>;
  damaged: string[];
  /** The settings file the stand-in instance holds (null: none yet). */
  settings: Record<string, unknown> | null;
  /** The keys object the stand-in instance holds (the text of the page's `keys` object), or null. */
  keys: string | null;
}

async function open(page: Page, damaged: string[] = [], undo: string | null = null, patchJson: string | null = null, morph: { json: string; position: number } | null = null, settings: Record<string, unknown> | null = null, more: { keys?: string | null; interrupted?: string; where?: 'keychain' | 'file' } = {}): Promise<void> {
  await page.addInitScript(({ damagedFiles, undoText, held, morphHeld, settingsHeld, moreHeld }) => {
    const w = window as unknown as { stub: Stub; otomancerSend(line: string): void; otomancerKeyboard(typing: boolean): void; otomancerReceive(line: string): void };
    w.stub = { sent: [], keyboard: [], entries: {}, damaged: damagedFiles, settings: settingsHeld, keys: moreHeld.keys ?? null };
    w.otomancerKeyboard = (typing) => void w.stub.keyboard.push(typing);
    w.otomancerSend = (line) => {
      const message = JSON.parse(line) as { t: string };
      w.stub.sent.push(message);
      // Capture: the instance has no engine here, so it answers that nothing was captured.
      if (message.t === 'capture') setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'captured', ok: false })));
      if (message.t === 'hello') setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'state', json: held, macros: [0, 0, 0, 0], morphPosition: morphHeld?.position ?? 0, ...(morphHeld ? { morph: { engaged: true, json: morphHeld.json } } : {}), ...(undoText === null ? {} : { undo: undoText }), ...(moreHeld.interrupted ? { interrupted: moreHeld.interrupted } : {}) })));
      // The provider keys, as the instance answers for them (plugin/src/ui_bridge.cpp): `get`, the whole object by `put`, and `delete`.
      if (message.t === 'keys') {
        const request = message as unknown as { id: number; op: string; value?: string };
        if (request.op === 'put') w.stub.keys = request.value!;
        if (request.op === 'delete') w.stub.keys = null;
        setTimeout(() => w.otomancerReceive(JSON.stringify({ t: 'keysResult', id: request.id, ok: true, value: request.op === 'get' ? w.stub.keys : null, where: request.op === 'get' && w.stub.keys === null ? 'none' : moreHeld.where ?? 'keychain' })));
      }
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
  }, { damagedFiles: damaged, undoText: undo, held: patchJson, morphHeld: morph, settingsHeld: settings, moreHeld: more });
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

test('Generate mode has the editor, the Library and the Generation thread with its Prompt, and no Share', async ({ page }) => {
  await open(page);
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('design-panel')).toBeVisible();
  await expect(page.getByTestId('rail-search')).toBeVisible();
  for (const id of ['thread', 'prompt-composer']) await expect(page.getByTestId(id)).toBeVisible();
  await expect(page.getByTestId('share')).toHaveCount(0);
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
  // B comes from the Library, or is described with a Prompt (there is no key here, so Generation says it is off).
  await expect(page.getByTestId('morph-picker')).toBeVisible();
  await expect(page.getByTestId('morph-describe')).toBeVisible();
  await expect(page.getByTestId('morph-off-reason')).toBeVisible();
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

test('Settings in the Plugin have Providers, MIDI, Language and Privacy, and there is no tempo lock anywhere', async ({ page }) => {
  await open(page);
  await expect(page.getByTestId('pattern-tempo-lock')).toHaveCount(0);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('settings-panel')).toBeVisible();
  await expect(page.locator('[data-testid^="settings-tab-"]')).toHaveCount(4);
  await expect(page.getByTestId('settings-tab-storage')).toHaveCount(0); // the browser's storage: the Library is files here
  await expect(page.getByTestId('key-input-openai')).toBeVisible(); // it opens on Providers
  await page.getByTestId('settings-tab-midi').click();
  await expect(page.getByTestId('midi-settings')).toBeVisible();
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
  await page.getByTestId('settings-tab-midi').click();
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

// Generation in the Plugin (docs/plugin-window.md, Generation; docs/privacy.md, Plugin). The provider is a stand-in at the network seam, as
// in smoke.spec.ts: the page's own `fetch` and adapters run, under the Plugin page's Content-Security-Policy. No real provider is called.
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
// A Refinement's answer starts with the two declarations of its schema; without them it is invalid and the call is retried once, so a stand-in
// that answers a Refinement with a new sound's answer sees two calls for it, a moment apart.
function glassRainStream(refinement = false): string {
  const fresh = readFileSync(fileURLToPath(new URL('../test/fixtures/glass-rain.arrays.json', import.meta.url)), 'utf8');
  const answer = refinement ? JSON.stringify({ changesMacros: false, changesPattern: false, ...JSON.parse(fresh), name: 'Darker Rain' }) : fresh;
  const events = [
    { type: 'response.created' },
    ...(answer.match(/[\s\S]{1,200}/g) ?? []).map((delta) => ({ type: 'response.output_text.delta', delta })),
    { type: 'response.completed', response: { status: 'completed', usage: { input_tokens: 4480, output_tokens: 1118, input_tokens_details: { cached_tokens: 4460 } } } },
  ];
  return events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
}
const SECRET = 'sk-plugin-GENERATION-4321';
const heldKeys = JSON.stringify({ version: 1, keys: { openai: SECRET } });
const libraryPuts = async (page: Page, store: string) => (await stub(page)).sent.filter((m) => m.t === 'library' && m.op === 'put' && m.store === store);

test('the Plugin page carries the documented Content-Security-Policy', async ({ page }) => {
  await open(page);
  const doc = readFileSync(fileURLToPath(new URL('../../docs/privacy.md', import.meta.url)), 'utf8');
  const block = /Plugin's Content Security Policy[\s\S]*?```[^\n]*\n([\s\S]*?)```/.exec(doc)?.[1];
  expect(block, 'the Plugin CSP block is missing from docs/privacy.md').toBeTruthy();
  expect(await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content')).toBe(block!.replace(/;\s*\n\s*/g, '; ').trim());
});

test('a Prompt makes a Variation that is a Library entry on disk, with the key from the instance; Refinement works; nothing is in the page\'s storage', async ({ page }) => {
  const calls: { authorization: string | undefined; body: string }[] = [];
  const violations: string[] = [];
  await page.addInitScript(() => document.addEventListener('securitypolicyviolation', (e) => ((window as unknown as { __csp: string[] }).__csp ??= []).push(`${e.violatedDirective} ${e.blockedURI}`)));
  await page.route('https://api.openai.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const body = route.request().postData() ?? '';
    calls.push({ authorization: route.request().headers().authorization, body });
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'text/event-stream' }, body: glassRainStream(body.includes('Instruction: ')) });
  });
  await open(page, [], null, null, null, null, { keys: heldKeys });
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0); // the instance has the key, so Generation is on
  await page.getByTestId('prompt-bar').click();
  await expect(page.getByTestId('prompt-sheet')).toBeVisible();
  await page.getByTestId('prompt-composer').fill('glassy rain');
  await page.getByTestId('generate').click();
  await expect(page.getByTestId('card-name')).toHaveText('Glass Rain', { timeout: 15_000 });
  await expect(page.getByTestId('patch-name')).toHaveText('Glass Rain');
  expect(calls).toHaveLength(1);
  expect(calls[0]!.authorization).toBe(`Bearer ${SECRET}`);

  // The Variation is a Library entry on disk with its Provenance, the Generation is a record beside it, and the Patch went to the instance.
  const entries = (await libraryPuts(page, 'entries')).map((m) => m.value as unknown as { origin: string; provenance: { prompt: string; links: { generation: string } } });
  const variation = entries.find((e) => e.origin === 'variation')!;
  expect(variation.provenance.prompt).toBe('glassy rain');
  const generations = (await libraryPuts(page, 'generations')).map((m) => m.value as unknown as { id: string; text: string });
  expect(generations).toHaveLength(1);
  expect(generations[0]).toMatchObject({ text: 'glassy rain', id: variation.provenance.links.generation });
  expect((await stub(page)).sent.some((m) => m.t === 'loadPatch' && (m as { slot?: number }).slot === 0)).toBe(true);

  // The instance is told a Generation runs, and that it ended: a window closed in between is shown as interrupted.
  const running = (await stub(page)).sent.filter((m) => m.t === 'running').map((m) => m.data);
  expect(running).toHaveLength(2);
  expect(JSON.parse(running[0]!)).toMatchObject({ kind: 'new', text: 'glassy rain', count: 1, provider: 'openai' });
  expect(running[1]).toBeNull();

  // Refinement: the same machine, with the Patch to start from.
  await page.getByTestId('mode-refine').click();
  await page.getByTestId('prompt-composer').fill('make it darker');
  await page.getByTestId('generate').click();
  await expect.poll(() => calls.length, { timeout: 15_000 }).toBe(2);
  await expect.poll(async () => (await libraryPuts(page, 'generations')).length).toBe(2);
  expect(calls).toHaveLength(2); // a valid answer is not retried
  expect(calls[1]!.body).toContain('make it darker');
  expect(calls[1]!.body).toContain('Glass Rain');
  await expect.poll(async () => (await libraryPuts(page, 'generations')).length).toBe(2);

  // The key is in no storage of the page, and no policy was broken by the provider calls.
  const storage = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  expect(storage).not.toContain(SECRET);
  expect(await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? [])).toEqual(violations);
});

test('typing a Prompt asks for the keyboard and plays no note', async ({ page }) => {
  await open(page, [], null, null, null, null, { keys: heldKeys });
  await page.getByTestId('view-generate').click();
  await page.getByTestId('prompt-composer').click();
  await expect.poll(async () => (await stub(page)).keyboard.at(-1)).toBe(true);
  await page.keyboard.type('zxc q');
  await expect(page.getByTestId('prompt-composer')).toHaveValue('zxc q');
  expect(await played(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await stub(page)).keyboard.at(-1)).toBe(false);
});

test('a key entered is handed to the instance only, a session key never is, and forgetting it asks the instance to forget', async ({ page }) => {
  await page.route('https://api.openai.com/**', (route) =>
    route.fulfill({ status: route.request().method() === 'OPTIONS' ? 204 : 200, headers: { ...CORS, 'content-type': 'application/json' }, body: route.request().method() === 'OPTIONS' ? '' : JSON.stringify({ data: [{ id: 'gpt-6.2-sol' }] }) }),
  );
  await open(page);
  await expect(page.getByTestId('no-key-banner')).toBeVisible();
  await page.getByTestId('add-key').click();
  await expect(page.getByTestId('disclosure-openai')).toContainText('on this computer');
  await page.getByTestId('key-input-openai').fill(SECRET);
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('key-result-openai')).toHaveAttribute('data-kind', 'ok');
  await expect(page.getByTestId('key-mask-openai')).toContainText('••••4321');
  await expect(page.getByTestId('no-key-banner')).toHaveCount(0);
  expect(JSON.parse((await stub(page)).keys!)).toEqual({ version: 1, keys: { openai: SECRET } });
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain(SECRET);
  // Settings says where the keys are, and nothing about a browser.
  await page.getByTestId('disclosure-details-openai').click();
  await expect(page.getByTestId('privacy-keys-where')).toHaveAttribute('data-where', 'keychain');
  await expect(page.getByTestId('privacy-section')).not.toContainText('this browser');
  await expect(page.getByTestId('privacy-section').locator('a')).toHaveCount(0); // the window opens no page: addresses are shown to copy
  await page.getByTestId('settings-tab-providers').click();
  await page.getByTestId('key-forget-openai').click();
  await expect.poll(async () => (await stub(page)).keys).toBeNull();
  // A session key stays in the page: the instance is never given it.
  await page.getByTestId('key-remember-openai').uncheck();
  await expect(page.getByTestId('providers-section')).toContainText('until this window closes');
  await page.getByTestId('key-input-openai').fill('sk-session-ONLY-5555');
  await page.getByTestId('key-save-openai').click();
  await expect(page.getByTestId('key-mask-openai')).toContainText('••••5555');
  expect((await stub(page)).keys).toBeNull();
  expect(JSON.stringify((await stub(page)).sent)).not.toContain('ONLY-5555');
  // Where the OpenRouter connect needs a pop-up and a page that reloads, the Plugin offers the pasted key only.
  await expect(page.getByTestId('openrouter-connect')).toHaveCount(0);
});

test('a Generation that a closed window cancelled is shown as interrupted in the next window, and nothing was loaded or archived', async ({ page }) => {
  const note = JSON.stringify({ id: 'gen-1', kind: 'new', text: 'lunar landscape', sourceName: null, target: 'a', provider: 'openai', model: 'gpt-6.2-sol', local: false, count: 2 });
  await open(page, [], null, null, null, null, { keys: heldKeys, interrupted: note });
  await expect(page.getByTestId('toast').last()).toContainText('Interrupted');
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('turn-text')).toHaveText('lunar landscape');
  await expect(page.getByTestId('turn-cancelled')).toHaveCount(2);
  await expect(page.getByTestId('turn-cancelled').first()).toContainText('Interrupted');
  await expect(page.getByTestId('patch-name')).toHaveText('Init');
  expect(await libraryPuts(page, 'generations')).toEqual([]);
  expect((await stub(page)).sent.filter((m) => m.t === 'running')).toEqual([]);
});

test('a Generation, its cards and the Prompt sheet fit the minimum window width', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 480 });
  await open(page, [], null, null, null, null, { keys: heldKeys, interrupted: JSON.stringify({ id: 'g', kind: 'new', text: 'a long prompt that describes a sound at some length', sourceName: null, target: 'a', provider: 'openai', model: 'm', local: false, count: 4 }) });
  await page.getByTestId('prompt-bar').click();
  await expect(page.getByTestId('prompt-sheet')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  await page.getByTestId('sheet-close').click();
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('thread')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
  await page.getByTestId('settings').click();
  await expect(page.getByTestId('providers-section')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(800);
});

// A Reference image in the Plugin's window (docs/plugin-window.md, Images): the file picker is the way in on every platform. In the real
// webview of Linux (WebKitGTK on a virtual X display, plugin/tests/gui_generation_test.cpp) a pasted image never reaches the page and a dragged
// file arrives as a link that navigates the webview away, so paste and drag and drop are not offered and a drop is cancelled. In WebView2 on
// Windows (plugin/tests/webview2_image_test.cpp) paste works and is offered; a drop is still not (see the next test).
test('the file picker attaches an image in the Plugin page; a pasted or dropped file is not taken, and a drop is cancelled (Linux)', async ({ page }) => {
  await open(page, [], null, null, null, null, { keys: heldKeys });
  await page.getByTestId('prompt-bar').click();
  await expect(page.getByTestId('image-attach')).toBeVisible();
  const jpeg = Buffer.from(
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 40;
      c.height = 20;
      c.getContext('2d')!.fillRect(0, 0, 40, 20);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
      let s = '';
      for (const b of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(b);
      return btoa(s);
    }),
    'base64',
  );
  const send = (kind: 'paste' | 'drop') =>
    page.evaluate(
      ([k, b64]) => {
        const dt = new DataTransfer();
        dt.items.add(new File([Uint8Array.from(atob(b64!), (c) => c.charCodeAt(0))], 'x.jpg', { type: 'image/jpeg' }));
        const target = document.querySelector('[data-testid="prompt-composer"]')!;
        const init = { bubbles: true, cancelable: true };
        const event = k === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent('drop', { ...init, dataTransfer: dt });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      },
      [kind, jpeg.toString('base64')] as const,
    );
  expect(await send('paste')).toBe(false);
  expect(await send('drop')).toBe(true); // cancelled: the webview does not navigate to it
  await expect(page.getByTestId('image-thumbnail')).toHaveCount(0);
  await expect(page.getByTestId('image-status')).toHaveText('');
  await page.getByTestId('image-input').setInputFiles({ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await expect(page.getByTestId('image-thumbnail')).toBeVisible();
  await expect(page.getByTestId('image-disclosure')).toBeVisible();
});

// The page of the Windows window is told apart by Edge's user agent (src/engine/pluginPlatform.ts): the same file picker, and paste as well.
test.describe('in the Windows window (WebView2)', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0' });
  test('a pasted image is attached, a pasted text is not, and a drop is still cancelled and not taken', async ({ page }) => {
    await open(page, [], null, null, null, null, { keys: heldKeys });
    await page.getByTestId('prompt-bar').click();
    await expect(page.getByTestId('image-attach')).toBeVisible();
    const b64 = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 40;
      c.height = 20;
      c.getContext('2d')!.fillRect(0, 0, 40, 20);
      const blob = await new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.9));
      let s = '';
      for (const b of new Uint8Array(await blob.arrayBuffer())) s += String.fromCharCode(b);
      return btoa(s);
    });
    const dispatch = (kind: 'paste' | 'drop', text: string) =>
      page.evaluate(
        ([k, data, t]) => {
          const dt = new DataTransfer();
          dt.items.add(new File([Uint8Array.from(atob(data!), (c) => c.charCodeAt(0))], 'x.jpg', { type: 'image/jpeg' }));
          if (t) dt.setData('text/plain', t);
          const target = document.querySelector('[data-testid="prompt-composer"]')!;
          const init = { bubbles: true, cancelable: true };
          const event = k === 'paste' ? new ClipboardEvent('paste', { ...init, clipboardData: dt }) : new DragEvent('drop', { ...init, dataTransfer: dt });
          target.dispatchEvent(event);
          return event.defaultPrevented;
        },
        [kind, b64, text] as const,
      );
    expect(await dispatch('drop', '')).toBe(true); // cancelled, and nothing attached
    await expect(page.getByTestId('image-thumbnail')).toHaveCount(0);
    expect(await dispatch('paste', 'copied from a document')).toBe(false); // a copy that carries text is text
    await expect(page.getByTestId('image-thumbnail')).toHaveCount(0);
    expect(await dispatch('paste', '')).toBe(true);
    await expect(page.getByTestId('image-thumbnail')).toBeVisible();
    await expect(page.getByTestId('image-disclosure')).toBeVisible();
  });
});

test('a Generation from an image that a closed window cancelled says so, without the image', async ({ page }) => {
  const note = JSON.stringify({ id: 'gen-2', kind: 'new', text: 'lunar landscape', sourceName: null, target: 'a', provider: 'openai', model: 'gpt-6.2-sol', local: false, count: 2, image: true });
  await open(page, [], null, null, null, null, { keys: heldKeys, interrupted: note });
  await page.getByTestId('view-generate').click();
  await expect(page.getByTestId('turn-cancelled')).toHaveCount(2);
  await expect(page.getByTestId('turn-interrupted-image')).toBeVisible();
  await expect(page.getByTestId('turn-thumbnail')).toHaveCount(0);
});
