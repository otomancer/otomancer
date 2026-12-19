// The build guards of the Daisy firmware (firmware/daisy-bench), tested on SYNTHETIC make output, linker scripts and size
// output: no ARM toolchain or libDaisy is involved, and none of these numbers is a measurement.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from '../lib/render.ts';

const dir = join(root, 'firmware/daisy-bench');
const sh = (script: string, args: string[], input = '') => spawnSync('bash', [join(dir, script), ...args], { input, encoding: 'utf8' });

const CXX = (flags: string) => `arm-none-eabi-g++ -c ${flags} -std=gnu++20 -o build/engine.o ../../core/src/engine.cpp\n`;
const OK_FLAGS = '-O2 -fno-exceptions -fno-rtti';

test('the firmware refuses the same fast-math set as the CMake guard', () => {
  assert.equal(sh('check-flags.sh', [], CXX(OK_FLAGS)).status, 0);
  for (const bad of ['-ffast-math', '-Ofast', '-funsafe-math-optimizations', '-ffinite-math-only', '-fassociative-math', '-freciprocal-math']) {
    assert.equal(sh('check-flags.sh', [], CXX(`${OK_FLAGS} ${bad}`)).status, 1, bad);
  }
});

test('the shared fast-math guard also reads compile lines on stdin', () => {
  const guard = join(root, 'scripts/check-no-fast-math.sh');
  assert.equal(spawnSync(guard, ['--stdin', 'x'], { input: 'g++ -O2 -c a.cpp', encoding: 'utf8' }).status, 0);
  assert.equal(spawnSync(guard, ['--stdin', 'x'], { input: 'g++ -fassociative-math -c a.cpp', encoding: 'utf8' }).status, 1);
});

test('a C++ compile line without -fno-exceptions or -fno-rtti is a refusal, and no compile line at all is too', () => {
  assert.equal(sh('check-flags.sh', [], CXX('-O2 -fno-rtti')).status, 1);
  assert.equal(sh('check-flags.sh', [], CXX('-O2 -fno-exceptions')).status, 1);
  assert.equal(sh('check-flags.sh', [], CXX(OK_FLAGS) + CXX('-O2 -fno-exceptions')).status, 1); // one bad line is enough
  assert.equal(sh('check-flags.sh', [], 'echo nothing to compile\n').status, 1);
});

const withScript = (text: string, fn: (path: string) => void) => {
  const d = mkdtempSync(join(tmpdir(), 'llm-lds-'));
  try {
    writeFileSync(join(d, 's.lds'), text);
    fn(join(d, 's.lds'));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
};
const LDS = (flash: string) => `MEMORY\n{\n  FLASH (RX)      : ORIGIN = 0x08000000, LENGTH = ${flash}\n  DTCMRAM (RWX)   : ORIGIN = 0x20000000, LENGTH = 128K\n}\n`;
const SIZE = (text: number, data: number) => `   text\t   data\t    bss\t    dec\t    hex\tfilename\n${text}\t${data}\t1000\t0\t0\tx.elf\n`;

test('the image size is checked against the FLASH region of the linker script', () => {
  withScript(LDS('128K'), (p) => {
    assert.equal(sh('check-size.sh', [p], SIZE(100000, 1000)).status, 0);
    assert.equal(sh('check-size.sh', [p], SIZE(131072, 0)).status, 0); // exactly full
    const over = sh('check-size.sh', [p], SIZE(131072, 1));
    assert.equal(over.status, 1);
    assert.match(over.stderr, /over by 1 bytes/);
    assert.equal(sh('check-size.sh', [p], 'garbage').status, 2);
  });
  withScript(LDS('1M'), (p) => assert.equal(sh('check-size.sh', [p], SIZE(500000, 0)).status, 0));
  withScript('MEMORY { RAM : ORIGIN = 0, LENGTH = 1K }', (p) => assert.equal(sh('check-size.sh', [p], SIZE(1, 1)).status, 2));
});

test('the SDRAM linker script lists every core source by build-directory path, from the one glob', () => {
  const r = sh('gen-ldscript.sh', [join(root, 'core/src'), 'build']);
  assert.equal(r.status, 0, r.stderr);
  const sources = readdirSync(join(root, 'core/src')).filter((f) => f.endsWith('.cpp')).map((f) => f.replace(/\.cpp$/, ''));
  assert.ok(sources.length >= 6);
  for (const s of sources) assert.match(r.stdout, new RegExp(`^\\s+\\*build/${s}\\.o\\(\\.bss \\.bss\\.\\* COMMON\\)$`, 'm'), s);
  assert.doesNotMatch(r.stdout, /@CORE_OBJECTS@/);
  assert.doesNotMatch(r.stdout, /^\s+\*[a-z_]+\.o\(/m, 'no flat object-name pattern that could match a libDaisy object');
  assert.match(r.stdout, /INSERT BEFORE \.bss;/);
});
