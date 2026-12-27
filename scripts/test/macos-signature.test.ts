// scripts/sign-macos.sh and scripts/check-macos-signature.sh, against a stand-in `codesign` that models what matters: a bundle is sealed by a
// record of its Info.plist, so an unsealed bundle or one changed after sealing fails `--verify`. The real codesign runs in CI on macOS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from '../lib/render.ts';

const sign = join(root, 'scripts/sign-macos.sh');
const check = join(root, 'scripts/check-macos-signature.sh');

// `codesign --force [--deep] --sign - <path>` seals a bundle (or a file: nothing to do); `--verify ... <path>` checks the seal; `-dvv <path>` says
// whether resources are sealed; `--remove-signature` does nothing to a file. Every call is appended to $CODESIGN_LOG.
const faithful = `#!/bin/sh
echo "$@" >> "$CODESIGN_LOG"
for last; do :; done
mode=sign; for a in "$@"; do case "$a" in --verify) mode=verify ;; -dvv) mode=describe ;; esac; done
[ -d "$last/Contents" ] || exit 0
seal="$last/Contents/_CodeSignature/CodeResources"
now=$(cksum < "$last/Contents/Info.plist")
if [ $mode = verify ]; then
  [ -f "$seal" ] || { echo "$last: code object is not signed at all" >&2; exit 1; }
  [ "$(cat "$seal")" = "$now" ] || { echo "$last: a sealed resource is missing or invalid" >&2; exit 1; }
  exit 0
fi
if [ $mode = describe ]; then
  if [ -f "$seal" ]; then echo "Sealed Resources version=2 rules=13 files=1" >&2; else echo "Sealed Resources=none" >&2; fi
  exit 0
fi
mkdir -p "$last/Contents/_CodeSignature"; echo "$now" > "$seal"
`;
const gullible = '#!/bin/sh\nfor a in "$@"; do case "$a" in -dvv) echo "Sealed Resources version=2" >&2 ;; esac; done\nexit 0\n';

function setup(codesign: string) {
  const dir = mkdtempSync(join(tmpdir(), 'llm-codesign-'));
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'codesign'), codesign);
  chmodSync(join(bin, 'codesign'), 0o755);
  const assets = join(dir, 'assets');
  for (const b of ['Otomancer.clap', 'Otomancer.vst3']) {
    mkdirSync(join(assets, b, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(assets, b, 'Contents/Info.plist'), `<plist>${b}</plist>`);
    writeFileSync(join(assets, b, 'Contents/MacOS/Otomancer'), 'binary');
    chmodSync(join(assets, b, 'Contents/MacOS/Otomancer'), 0o755);
  }
  const log = join(dir, 'codesign.log');
  writeFileSync(log, '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, CODESIGN_LOG: log };
  const run = (script: string, ...args: string[]) => spawnSync('bash', [script, ...args], { encoding: 'utf8', env });
  const calls = () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
  return { dir, assets, run, calls };
}

test('a sealed folder passes, and the check proves it can tell a bad bundle from a good one', () => {
  const { dir, assets, run } = setup(faithful);
  try {
    assert.equal(run(sign, join(assets, 'Otomancer.clap'), join(assets, 'Otomancer.vst3')).status, 0);
    const r = run(check, assets);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Otomancer\.clap/);
    assert.match(r.stdout, /Otomancer\.vst3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an unsealed bundle fails, and the message names it', () => {
  const { dir, assets, run } = setup(faithful);
  try {
    run(sign, join(assets, 'Otomancer.clap'));  // the .vst3 is left unsealed
    const r = run(check, assets);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Otomancer\.vst3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a bundle changed after it was sealed fails', () => {
  const { dir, assets, run } = setup(faithful);
  try {
    run(sign, join(assets, 'Otomancer.clap'), join(assets, 'Otomancer.vst3'));
    writeFileSync(join(assets, 'Otomancer.vst3/Contents/Info.plist'), '<plist>changed</plist>');
    const r = run(check, assets);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Otomancer\.vst3/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check fails when its own negative control passes (a verify that accepts anything)', () => {
  const { dir, assets, run } = setup(gullible);
  try {
    for (const b of ['Otomancer.clap', 'Otomancer.vst3']) {
      mkdirSync(join(assets, b, 'Contents/_CodeSignature'), { recursive: true });
      writeFileSync(join(assets, b, 'Contents/_CodeSignature/CodeResources'), 'x');
    }
    const r = run(check, assets);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /does not discriminate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check does not touch the bundles it was given, and a folder with none is an error', () => {
  const { dir, assets, run } = setup(faithful);
  try {
    run(sign, join(assets, 'Otomancer.clap'), join(assets, 'Otomancer.vst3'));
    const before = readFileSync(join(assets, 'Otomancer.clap/Contents/Info.plist'), 'utf8');
    run(check, assets);
    assert.equal(readFileSync(join(assets, 'Otomancer.clap/Contents/Info.plist'), 'utf8'), before);
    assert.ok(existsSync(join(assets, 'Otomancer.clap/Contents/_CodeSignature/CodeResources')));
    const empty = join(dir, 'empty');
    mkdirSync(empty);
    assert.notEqual(run(check, empty).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the executables are signed before the bundle, which is signed with --force --deep; a helper in Contents/Helpers is signed too', () => {
  const { dir, assets, run, calls } = setup(faithful);
  try {
    const bundle = join(assets, 'Otomancer.clap');
    mkdirSync(join(bundle, 'Contents/Helpers'), { recursive: true });
    writeFileSync(join(bundle, 'Contents/Helpers/helper'), 'helper');
    chmodSync(join(bundle, 'Contents/Helpers/helper'), 0o755);
    assert.equal(run(sign, bundle).status, 0);
    const lines = calls().filter((l) => l.startsWith('--force'));
    const at = (needle: string) => lines.findIndex((l) => l.includes(needle));
    const bundleAt = lines.findIndex((l) => l.endsWith('Otomancer.clap'));
    assert.ok(at('Contents/MacOS/Otomancer') >= 0 && at('Contents/MacOS/Otomancer') < bundleAt, lines.join('\n'));
    assert.ok(at('Contents/Helpers/helper') >= 0 && at('Contents/Helpers/helper') < bundleAt, lines.join('\n'));
    assert.match(lines[bundleAt], /--force/);
    assert.match(lines[bundleAt], /--deep/);
    assert.match(lines[bundleAt], /--sign -/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a bundle with no Contents/MacOS, or no executable in it, is an error, not a bundle signed with nothing in it', () => {
  const { dir, assets, run } = setup(faithful);
  try {
    rmSync(join(assets, 'Otomancer.clap/Contents/MacOS'), { recursive: true });
    const r = run(sign, join(assets, 'Otomancer.clap'));
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Contents\/MacOS/);
    chmodSync(join(assets, 'Otomancer.vst3/Contents/MacOS/Otomancer'), 0o644);
    const r2 = run(sign, join(assets, 'Otomancer.vst3'));
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /no executable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the check also asks for the seal itself: a bundle that verifies but has none sealed is refused', () => {
  // A verify that says yes to everything, with a describe that says nothing is sealed.
  const half = `#!/bin/sh
for a in "$@"; do case "$a" in -dvv) echo "Sealed Resources=none" >&2; exit 0 ;; esac; done
exit 0
`;
  const { dir, assets, run } = setup(half);
  try {
    for (const b of ['Otomancer.clap', 'Otomancer.vst3']) {
      mkdirSync(join(assets, b, 'Contents/_CodeSignature'), { recursive: true });
      writeFileSync(join(assets, b, 'Contents/_CodeSignature/CodeResources'), 'x');
    }
    const r = run(check, assets);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Sealed Resources/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
