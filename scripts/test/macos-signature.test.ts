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

// `codesign --force [--deep] --sign - <path>` seals a bundle (or a file: nothing to do); `--verify ... <path>` checks the seal.
const faithful = `#!/bin/sh
for last; do :; done
verify=0; for a in "$@"; do [ "$a" = --verify ] && verify=1; done
[ -d "$last/Contents" ] || exit 0
seal="$last/Contents/_CodeSignature/CodeResources"
now=$(cksum < "$last/Contents/Info.plist")
if [ $verify = 1 ]; then
  [ -f "$seal" ] || { echo "$last: code object is not signed at all" >&2; exit 1; }
  [ "$(cat "$seal")" = "$now" ] || { echo "$last: a sealed resource is missing or invalid" >&2; exit 1; }
  exit 0
fi
mkdir -p "$last/Contents/_CodeSignature"; echo "$now" > "$seal"
`;
const gullible = '#!/bin/sh\nexit 0\n';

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
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const run = (script: string, ...args: string[]) => spawnSync('bash', [script, ...args], { encoding: 'utf8', env });
  return { dir, assets, run };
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
