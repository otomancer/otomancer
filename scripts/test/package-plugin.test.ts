// The Plugin archive: per OS, the .clap and .vst3 from the build plus the copy instructions, in one folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from '../lib/render.ts';

const script = join(root, 'scripts/package-plugin.ts');

/** Fake build output laid out like clap-wrapper's: a .clap file and a .vst3 bundle directory. */
function fakeAssets(dir: string): string {
  const assets = join(dir, 'assets');
  mkdirSync(join(assets, 'Otomancer.vst3/Contents/x86_64-linux'), { recursive: true });
  writeFileSync(join(assets, 'Otomancer.clap'), 'clap');
  writeFileSync(join(assets, 'otomancer-ui-helper'), 'helper');
  writeFileSync(join(assets, 'otomancer-ui-webview.so'), 'webview');
  writeFileSync(join(assets, 'Otomancer.vst3/Contents/x86_64-linux/Otomancer.so'), 'vst3');
  return assets;
}

function pack(os: string, extra: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'llm-package-'));
  const out = join(dir, 'out');
  const r = spawnSync(process.execPath, [script, '--os', os, '--assets', fakeAssets(dir), '--out', out, ...extra], { encoding: 'utf8' });
  return { dir, out, r };
}

const hasUnzip = spawnSync('unzip', ['-v']).status === 0;
/** `tar` reads zips only when it is bsdtar (Windows, macOS), so a zip is read with unzip where there is one. */
function listing(archive: string): string[] {
  const r = archive.endsWith('.zip') && hasUnzip ? spawnSync('unzip', ['-Z1', archive], { encoding: 'utf8' }) : spawnSync('tar', ['-tf', archive], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.split('\n').filter(Boolean);
}

test('Linux: a tar.gz with the .clap, the .vst3 and the instructions in one folder', () => {
  const { dir, out, r } = pack('linux', ['--version', '1.2.3']);
  try {
    assert.equal(r.status, 0, r.stderr);
    const archive = join(out, 'otomancer-plugin-1.2.3-linux.tar.gz');
    assert.ok(existsSync(archive), r.stdout);
    const names = listing(archive);
    assert.ok(names.includes('Otomancer-plugin-linux/Otomancer.clap'));
    assert.ok(names.includes('Otomancer-plugin-linux/otomancer-ui-helper'), 'the window\'s helper process goes beside the .clap');
    assert.ok(names.includes('Otomancer-plugin-linux/otomancer-ui-webview.so'), 'and the webview module it loads');
    assert.ok(names.includes('Otomancer-plugin-linux/Otomancer.vst3/Contents/x86_64-linux/Otomancer.so'));
    assert.ok(names.includes('Otomancer-plugin-linux/INSTALL.txt'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the instructions say where to copy, per OS, and name the OS-specific hurdle', () => {
  const expectations: Record<string, RegExp[]> = {
    linux: [/~\/\.clap/, /~\/\.vst3/, /libwebkit2gtk-4\.1/],
    windows: [/Common Files\\CLAP/, /Common Files\\VST3/, /SmartScreen/],
    macos: [/Library\/Audio\/Plug-Ins\/CLAP/, /Library\/Audio\/Plug-Ins\/VST3/, /xattr -dr com\.apple\.quarantine/, /experimental/i, /ad hoc/i, /not notarized/i, /damaged/i, /Otomancer\.vst3/, /window/i],
  };
  for (const [os, patterns] of Object.entries(expectations)) {
    const { dir, out, r } = pack(os);
    try {
      assert.equal(r.status, 0, r.stderr);
      const ext = os === 'windows' ? 'zip' : 'tar.gz';
      const archive = join(out, `otomancer-plugin-${os}.${ext}`);
      assert.ok(existsSync(archive), `${os}: ${r.stdout}`);
      const extract = join(dir, 'x');
      mkdirSync(extract);
      const x = ext === 'zip' && hasUnzip ? spawnSync('unzip', ['-q', archive, '-d', extract]) : spawnSync('tar', ['-xf', archive, '-C', extract]);
      assert.equal(x.status, 0);
      const text = readFileSync(join(extract, `Otomancer-plugin-${os}/INSTALL.txt`), 'utf8');
      for (const p of patterns) assert.match(text, p, `${os}: ${p}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('it fails, naming the file, when the build output is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'llm-package-'));
  try {
    const r = spawnSync(process.execPath, [script, '--os', 'linux', '--assets', join(dir, 'none'), '--out', join(dir, 'out')], { encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /Otomancer\.clap/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
