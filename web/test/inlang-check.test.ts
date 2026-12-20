import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// CI runs `inlang check` on web/project.inlang. These tests keep that gate honest: it must be clean on the real
// messages and must fail on each kind of drift between a translation and English.

const web = fileURLToPath(new URL('..', import.meta.url));
const inlang = join(web, 'node_modules/.bin/inlang');

function check(project: string): { status: number | null; output: string } {
  const r = spawnSync(inlang, ['check', '--project', join(project, 'project.inlang')], { encoding: 'utf8' });
  return { status: r.status, output: r.stdout + r.stderr };
}

function withItalian(messages: Record<string, string>, run: (project: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'otomancer-inlang-'));
  try {
    cpSync(join(web, 'messages'), join(dir, 'messages'), { recursive: true });
    cpSync(join(web, 'project.inlang/settings.json'), join(dir, 'project.inlang/settings.json'));
    const settings = JSON.parse(readFileSync(join(dir, 'project.inlang/settings.json'), 'utf8'));
    settings.locales = ['en', 'it'];
    // The temporary project has only the UI messages, not the schema's generated ones.
    settings['plugin.inlang.messageFormat'].pathPattern = './messages/{locale}.json';
    settings.modules = [join(web, 'node_modules/@inlang/plugin-message-format/dist/index.js')];
    writeFileSync(join(dir, 'project.inlang/settings.json'), JSON.stringify(settings));
    writeFileSync(join(dir, 'messages/it.json'), JSON.stringify(messages));
    run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('the real messages pass the check', () => {
  const { status, output } = check(web);
  assert.equal(status, 0, output);
});

test('a key missing from a translation fails the check', () => {
  withItalian({ engine_ready: 'Motore pronto' }, (dir) => {
    const { status, output } = check(dir);
    assert.equal(status, 1);
    assert.match(output, /engine_loading\s+it\s+no translation/);
  });
});

test('an orphan key that English lacks fails the check', () => {
  withItalian({ orphan_key: 'Senza padre' }, (dir) => {
    const { status, output } = check(dir);
    assert.equal(status, 1);
    assert.match(output, /orphan_key/);
  });
});

test('a placeholder that differs from English fails the check', () => {
  withItalian({ engine_failed: 'Motore fallito: {errore}' }, (dir) => {
    const { status, output } = check(dir);
    assert.equal(status, 1);
    assert.match(output, /engine_failed\s+it\s+missing \{error\}/);
  });
});
