import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// docs/localization.md, Fonts: system fonts only for CJK, one stack per language so Han characters get Japanese or
// Chinese glyph forms. Nothing CJK is bundled.

const web = fileURLToPath(new URL('..', import.meta.url));
const css = readFileSync(join(web, 'src/fonts.css'), 'utf8');

const stackOf = (selector: string): string => {
  const rule = new RegExp(`${selector.replace(/[()]/g, '\\$&')}\\s*\\{([^}]*)\\}`).exec(css);
  assert.ok(rule, `no rule for ${selector}`);
  const font = /font-family:\s*([^;]+);/.exec(rule[1]!);
  assert.ok(font, `no font-family in ${selector}`);
  return font[1]!;
};

test('Japanese has its own system font stack, led by Japanese fonts', () => {
  const stack = stackOf(':lang(ja)');
  assert.match(stack, /Hiragino|Yu Gothic|Meiryo|Noto Sans CJK JP/);
  assert.doesNotMatch(stack, /SC|Simplified/);
  assert.match(stack, /sans-serif\s*$/);
});

test('Simplified Chinese has its own system font stack, led by Chinese fonts', () => {
  const stack = stackOf(':lang(zh-Hans)');
  assert.match(stack, /PingFang SC|Microsoft YaHei|Noto Sans CJK SC/);
  assert.doesNotMatch(stack, /Hiragino|Yu Gothic|Noto Sans CJK JP/);
  assert.match(stack, /sans-serif\s*$/);
});

test('no font is bundled: no @font-face, no font files in the app', () => {
  assert.doesNotMatch(css, /@font-face/);
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
  for (const root of ['src', 'public']) {
    assert.deepEqual(walk(join(web, root)).filter((f) => /\.(woff2?|ttf|otf|eot)$/i.test(f)), []);
  }
  assert.ok(existsSync(join(web, 'src/fonts.css')));
});
