// Prepares a Reference image for the harness with the app's own module. The preparation is browser canvas code
// (`web/src/image/prepare.ts`), so the harness runs that very file in Chromium instead of reimplementing it.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { chromium } from '@playwright/test';

const MODULE = new URL('../../web/src/image/prepare.ts', import.meta.url);

export interface PreparedFile {
  readonly mediaType: 'image/jpeg';
  /** Raw base64 of the JPEG, as `LlmRequest.image` takes it. */
  readonly data: string;
  readonly width: number;
  readonly height: number;
}

export interface ImagePreparer {
  prepare(path: string): Promise<PreparedFile>;
  close(): Promise<void>;
}

export async function chromiumPreparer(): Promise<ImagePreparer> {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto('about:blank');
    // The module is types-only TypeScript; stripped of them it is the JavaScript of the app's own file.
    const source = stripTypeScriptTypes(readFileSync(MODULE, 'utf8'));
    await page.addScriptTag({ type: 'module', content: `${source}\nwindow.__prepare = async (base64, name, type) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const { mediaType, data, width, height } = await prepareImage(new File([bytes], name, { type }));
      return { mediaType, data, width, height };
    };` });
    await page.waitForFunction(() => '__prepare' in window);
    return {
      async prepare(path) {
        const bytes = readFileSync(path).toString('base64');
        return page.evaluate(([b, n, t]) => (window as unknown as { __prepare: (b: string, n: string, t: string) => Promise<PreparedFile> }).__prepare(b!, n!, t!), [bytes, basename(path), 'image/jpeg'] as const);
      },
      close: () => browser.close(),
    };
  } catch (e) {
    await browser.close();
    throw e;
  }
}

/** Starts Chromium at the first image, so that a run which stops before any (no key, a wrong option) never launches it. */
export function lazyChromiumPreparer(): ImagePreparer {
  let started: Promise<ImagePreparer> | undefined;
  return {
    prepare: (path) => (started ??= chromiumPreparer()).then((p) => p.prepare(path)),
    close: async () => void (started && (await (await started).close())),
  };
}
