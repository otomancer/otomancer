// No -ffast-math on any target, enforced in the build configuration: the guard script on compile databases, and CMake
// itself refusing to configure when the flags are given.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { root } from '../lib/render.ts';

const guard = join(root, 'scripts/check-no-fast-math.sh');

function guardOn(compileCommands: string | undefined): number {
  const dir = mkdtempSync(join(tmpdir(), 'llm-fastmath-'));
  try {
    if (compileCommands !== undefined) writeFileSync(join(dir, 'compile_commands.json'), compileCommands);
    return spawnSync(guard, [dir], { encoding: 'utf8' }).status ?? -1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const entry = (flags: string) => JSON.stringify([{ directory: '/b', command: `c++ ${flags} -c x.cpp`, file: 'x.cpp' }]);

test('the guard passes on ordinary flags and fails on every fast-math spelling', () => {
  assert.equal(guardOn(entry('-O2 -std=c++20 -fno-exceptions')), 0);
  for (const bad of ['-ffast-math', '-Ofast', '-O3 -funsafe-math-optimizations', '-ffinite-math-only']) {
    assert.equal(guardOn(entry(`-O2 ${bad}`)), 1, bad);
  }
});

test('the guard fails when there is no compile database to inspect', () => {
  assert.equal(guardOn(undefined), 2);
});

test('CMake refuses to configure the core with fast-math in any flag variable', () => {
  const cases = [
    ['-DCMAKE_CXX_FLAGS=-ffast-math'],
    ['-DCMAKE_CXX_FLAGS=-Ofast'],
    ['-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_CXX_FLAGS_RELEASE=-O3 -ffast-math'],
    ['-DCMAKE_BUILD_TYPE=Debug', '-DCMAKE_CXX_FLAGS_DEBUG=-Ofast'],
  ];
  for (const flags of cases) {
    const dir = mkdtempSync(join(tmpdir(), 'llm-fastmath-cmake-'));
    try {
      const r = spawnSync('cmake', ['-S', join(root, 'core'), '-B', dir, ...flags], { encoding: 'utf8' });
      assert.notEqual(r.status, 0, flags.join(' '));
      assert.match(r.stderr, /fast-math/, flags.join(' '));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('the native build carries no fast-math flag (the WASM build is checked by scripts/build-wasm.sh)', () => {
  const r = spawnSync(guard, [join(root, 'build/core')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
