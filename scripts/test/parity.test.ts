// The residual measure and the resolved-script reader behind the native <-> WASM parity check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PARITY_LIMIT_DB, parseResolvedScript, residualDb } from '../lib/parity.ts';

const sine = (n: number, gain = 1): Float32Array => Float32Array.from({ length: n }, (_, i) => gain * Math.sin(i * 0.05));
const stereo = (g: number) => ({ left: sine(2000, g), right: sine(2000, g) });

test('the residual is the difference energy relative to the signal energy, in dB', () => {
  // A 0.01 % gain error is a difference 80 dB below the signal.
  assert.ok(Math.abs(residualDb(stereo(1), stereo(1.0001)) - -80) < 0.01);
  assert.ok(Math.abs(residualDb(stereo(1), stereo(1.1)) - -20) < 0.01);
  assert.equal(residualDb(stereo(1), stereo(1)), -Infinity);
  assert.equal(PARITY_LIMIT_DB, -80);
});

test('a residual against silence or between renders of different length is an error, not a pass', () => {
  const silent = { left: new Float32Array(10), right: new Float32Array(10) };
  assert.throws(() => residualDb(silent, silent), /silent/);
  assert.throws(() => residualDb(stereo(1), { left: sine(10), right: sine(10) }), /length/);
});

test('the resolved script is read back with exact frames', () => {
  const s = parseResolvedScript('@0 on 48 100\n@96000 off 48\nuntil @114688\n');
  assert.deepEqual(s.events, [
    { frame: 0, on: true, note: 48, velocity: 100 },
    { frame: 96000, on: false, note: 48, velocity: 0 },
  ]);
  assert.equal(s.frames, 114688);
  assert.throws(() => parseResolvedScript('@0 on 48 100\n'), /until/);
  assert.throws(() => parseResolvedScript('hello\n'), /not a resolved script line/);
});
