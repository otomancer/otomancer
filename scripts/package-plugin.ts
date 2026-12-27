// Packs the built Plugin for one OS: a folder with the .clap, the .vst3 and INSTALL.txt (where to copy them, and what
// the OS says about a download that is not signed with an identity, ADR 0006), as a .zip on Windows and a .tar.gz elsewhere. CI runs it on each
// OS after `pnpm build:plugin` and a release attaches the results.
// usage: node scripts/package-plugin.ts [--os linux|macos|windows] [--assets dir] [--out dir] [--version x.y.z]
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { root } from './lib/render.ts';

type Os = 'linux' | 'macos' | 'windows';

// The window's helper process and the webview module it loads (docs/plugin-window.md).
const linuxWindow = ['otomancer-ui-helper', 'otomancer-ui-webview.so'];

const instructions: Record<Os, string> = {
  linux: `Otomancer Plugin (Linux)

Copy Otomancer.clap, otomancer-ui-helper and otomancer-ui-webview.so (together) to ~/.clap and the Otomancer.vst3 folder
to ~/.vst3, then rescan plugins in your Plugin host.

The Plugin is an instrument (notes in, stereo audio out). Nothing is signed.
The Plugin's window needs libwebkit2gtk-4.1 (Debian and Ubuntu: apt install libwebkit2gtk-4.1-0) and a Plugin host that
uses X11 (or XWayland). Without the library the Plugin still plays, and its window says what to install.
`,
  windows: `Otomancer Plugin (Windows)

Copy Otomancer.clap to C:\\Program Files\\Common Files\\CLAP and Otomancer.vst3 to
C:\\Program Files\\Common Files\\VST3, then rescan plugins in your Plugin host.

The Plugin is an instrument (notes in, stereo audio out). Nothing is signed, so Windows SmartScreen may warn about the
download: choose "More info", then "Run anyway". If the files came in a downloaded zip, right-click the zip,
Properties, tick "Unblock" and extract it again.

The Plugin's window needs the Microsoft Edge WebView2 runtime (Windows 11 and most up-to-date Windows 10 have it; otherwise
https://developer.microsoft.com/microsoft-edge/webview2, "Evergreen"). Without it the Plugin still plays, but has no window.
The window keeps its data in %APPDATA%\\Otomancer, and provider keys in Windows Credential Manager.
In Bitwig a Plugin installed as both CLAP and VST3 may show only as CLAP.
`,
  macos: `Otomancer Plugin (macOS, experimental)

Copy Otomancer.clap to ~/Library/Audio/Plug-Ins/CLAP and Otomancer.vst3 to ~/Library/Audio/Plug-Ins/VST3 (or the same
folders under /Library), then rescan plugins in your Plugin host.

The macOS build is experimental. Both bundles are signed ad hoc (sealed as a whole, with no developer identity), not notarized,
so macOS puts a quarantine mark on the download and refuses to load the Plugin, or says it is "damaged". Once the archive is
extracted, and before you copy the files, clear the mark in Terminal, in the folder that holds them:

  xattr -dr com.apple.quarantine Otomancer.clap Otomancer.vst3

The Plugin's window is a panel of a helper program (otomancer-ui-helper, inside each bundle) that is kept over the Plugin
host's window; it needs macOS 12 or later on Apple Silicon. If the window does not open or stays grey, the Plugin's log is
~/Library/Logs/Otomancer/ui.log: send it with the report.
`,
};

const { values } = parseArgs({
  options: { os: { type: 'string' }, assets: { type: 'string' }, out: { type: 'string' }, version: { type: 'string' } },
});
const os = (values.os ?? ({ win32: 'windows', darwin: 'macos' } as Record<string, string>)[process.platform] ?? 'linux') as Os;
if (!(os in instructions)) {
  console.error(`package-plugin: unknown --os "${os}" (linux, macos, windows)`);
  process.exit(2);
}
const assets = resolve(values.assets ?? join(root, 'build/plugin/assets'));
const out = resolve(values.out ?? join(root, 'build/plugin/archives'));
for (const f of ['Otomancer.clap', 'Otomancer.vst3', ...(os === 'linux' ? linuxWindow : [])]) {
  if (!existsSync(join(assets, f))) {
    console.error(`package-plugin: ${join(assets, f)} is missing: run "pnpm build:plugin" first`);
    process.exit(2);
  }
}

// What ships has no test hook: the gui test's layout sampling lives only in its own build of the webview module (docs/plugin-window.md, "What is verified, and how").
for (const f of os === 'linux' ? linuxWindow : []) {
  if (readFileSync(join(assets, f)).includes('OTOMANCER_GUI_TEST')) {
    console.error(`package-plugin: ${join(assets, f)} carries the gui test's hook (OTOMANCER_GUI_TEST)`);
    process.exit(1);
  }
}

// On Windows, Git Bash puts GNU tar (no zip) first on PATH: use the system's bsdtar by its path.
const tarExe = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
const tar = spawnSync(tarExe, ['--version'], { encoding: 'utf8' }).stdout ?? '';
const folder = `Otomancer-plugin-${os}`;
const archive = join(out, `otomancer-plugin-${values.version ? `${values.version}-` : ''}${os}.${os === 'windows' ? 'zip' : 'tar.gz'}`);
const stage = mkdtempSync(join(tmpdir(), 'otomancer-package-'));
try {
  // On Linux the window's files sit beside the .clap (the .vst3 bundle already holds its own copies).
  const files = ['Otomancer.clap', 'Otomancer.vst3', ...(os === 'linux' ? linuxWindow : [])];
  for (const f of files) cpSync(join(assets, f), join(stage, folder, f), { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(stage, folder, 'INSTALL.txt'), instructions[os].replace(/\n/g, os === 'windows' ? '\r\n' : '\n'));
  mkdirSync(out, { recursive: true });
  rmSync(archive, { force: true });
  let r;
  if (os !== 'windows') {
    // COPYFILE_DISABLE: macOS's tar would add ._ files for extended attributes, which are no part of a sealed bundle.
    r = spawnSync('tar', ['-czf', archive, '-C', stage, folder], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } });
  } else if (tar.includes('bsdtar')) {
    r = spawnSync(tarExe, ['-a', '-cf', archive, '-C', stage, folder], { stdio: 'inherit' });
  } else {
    r = spawnSync('zip', ['-qr', archive, folder], { cwd: stage, stdio: 'inherit' });
  }
  if (r.status !== 0) {
    console.error('package-plugin: could not create the archive');
    process.exit(1);
  }
} finally {
  rmSync(stage, { recursive: true, force: true });
}
console.log(archive);
