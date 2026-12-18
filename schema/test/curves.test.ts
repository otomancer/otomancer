import { test } from 'node:test';
import assert from 'node:assert/strict';
import { definition, normalizedToReal, realToNormalized } from '../src/index.ts';
import type { NumberSpec } from '../src/index.ts';

const near = (actual: number, expected: number, tol = 1e-4) =>
  assert.ok(Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)), `${actual} vs ${expected}`);

const lin: NumberSpec = { id: 't', type: 'float', min: -24, max: 6, unit: 'dB', curve: 'lin', default: 0, meaning: '' };
const log: NumberSpec = { id: 't', type: 'float', min: 20, max: 20000, unit: 'Hz', curve: 'log', default: 20, meaning: '' };
const log0: NumberSpec = { id: 't', type: 'float', min: 0, max: 2000, unit: 'ms', curve: 'log0', default: 0, meaning: '' };
const int: NumberSpec = { id: 't', type: 'int', min: 0, max: 24, unit: 'st', curve: 'int', default: 2, meaning: '' };

test('lin maps linearly between min and max', () => {
  near(normalizedToReal(lin, 0), -24);
  near(normalizedToReal(lin, 0.5), -9);
  near(normalizedToReal(lin, 1), 6);
  near(realToNormalized(lin, -9), 0.5);
});

test('log gives an equal ratio per step', () => {
  near(normalizedToReal(log, 0), 20);
  near(normalizedToReal(log, 0.5), 632.4555); // 20 * sqrt(1000)
  near(normalizedToReal(log, 1), 20000);
  near(realToNormalized(log, 632.4555), 0.5);
});

test('log0 starts at exactly 0 and follows max*(2^(10x)-1)/(2^10-1)', () => {
  assert.equal(normalizedToReal(log0, 0), 0);
  near(normalizedToReal(log0, 0.5), 60.6061); // 2000 * 31 / 1023
  near(normalizedToReal(log0, 1), 2000);
  assert.equal(realToNormalized(log0, 0), 0);
  near(realToNormalized(log0, 60.6061), 0.5);
});

test('int rounds to whole steps and maps back to the step position', () => {
  assert.equal(normalizedToReal(int, 0.5), 12);
  assert.equal(normalizedToReal(int, 0.51), 12);
  assert.equal(normalizedToReal(int, 0.55), 13);
  assert.equal(normalizedToReal(int, 1), 24);
  near(realToNormalized(int, 12), 0.5);
});

test('out-of-range inputs clamp', () => {
  near(normalizedToReal(lin, -1), -24);
  near(normalizedToReal(lin, 2), 6);
  near(realToNormalized(log, 5), 0);
  near(realToNormalized(log, 1e6), 1);
});

test('every numeric parameter in the definition round-trips', () => {
  const specs = [...definition.params, definition.tempo, ...definition.pattern.stepFields];
  for (const p of specs) {
    if (p.type !== 'float' && p.type !== 'int') continue;
    for (const x of [0, 0.1, 0.37, 0.5, 0.9, 1]) {
      const real = normalizedToReal(p, x);
      assert.ok(real >= p.min && real <= p.max, p.id);
      const back = normalizedToReal(p, realToNormalized(p, real));
      near(back, real, 1e-9);
    }
  }
});
