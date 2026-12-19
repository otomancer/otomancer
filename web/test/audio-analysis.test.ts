import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FLOOR_DB, levelFraction, levelsOf, scopeStart, spectrumBars } from '../src/state/audioAnalysis.ts';

const sine = (length: number, period: number, amplitude = 1) => Float32Array.from({ length }, (_, i) => amplitude * Math.sin((2 * Math.PI * i) / period));
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.05, `${actual} is not ${expected}`);

test('a full-scale sine reads 0 dB peak and -3 dB RMS; half the amplitude is 6 dB down', () => {
  close(levelsOf(sine(2048, 64)).peak, 0);
  close(levelsOf(sine(2048, 64)).rms, -3.01);
  close(levelsOf(sine(2048, 64, 0.5)).peak, -6.02);
});

test('over several channels the meter reads the loudest, so one clipping channel is not averaged away', () => {
  const levels = levelsOf(new Float32Array(2048), sine(2048, 64));
  close(levels.peak, 0);
  close(levels.rms, -3.01);
});

test('silence reads the floor', () => {
  assert.deepEqual(levelsOf(new Float32Array(2048)), { peak: FLOOR_DB, rms: FLOOR_DB });
});

test('the meter runs from the floor, -60 dB, to 0 dB', () => {
  assert.equal(levelFraction(-60), 0);
  assert.equal(levelFraction(-30), 0.5);
  assert.equal(levelFraction(0), 1);
  assert.equal(levelFraction(6), 1);
  assert.equal(levelFraction(-200), 0);
});

test('the scope starts at the first rising zero crossing, so a steady tone stands still', () => {
  // A sine of period 100 shifted by 30 samples crosses upwards at sample 70.
  const shifted = Float32Array.from({ length: 400 }, (_, i) => Math.sin((2 * Math.PI * (i + 30)) / 100 - 0.001));
  assert.equal(scopeStart(shifted, 200), 71);
});

test('with no crossing that leaves a full window, the scope starts at 0', () => {
  assert.equal(scopeStart(new Float32Array(400), 200), 0);
  const late = Float32Array.from({ length: 400 }, (_, i) => (i < 300 ? -1 : 1));
  assert.equal(scopeStart(late, 200), 0);
});

test('the spectrum bars are logarithmic in frequency, from 30 Hz to 16 kHz', () => {
  // 1024 bins at 48 kHz are 23.4 Hz apart. One loud bin at 1 kHz (bin 43) must light the bar holding 1 kHz.
  const bins = new Float32Array(1024).fill(-Infinity);
  bins[43] = -10;
  const bars = spectrumBars(bins, 48000, 32);
  assert.equal(bars.length, 32);
  // log(1008 / 30) / log(16000 / 30) * 32 = 17.9
  assert.deepEqual(bars.flatMap((v, i) => (v > 0 ? [i] : [])), [17]);
  assert.equal(bars[17], 1);
});

test('spectrum bars run from -90 dB to -10 dB, and silence is empty', () => {
  assert.deepEqual(spectrumBars(new Float32Array(1024).fill(-50), 48000, 4), [0.5, 0.5, 0.5, 0.5]);
  assert.deepEqual(spectrumBars(new Float32Array(1024).fill(-Infinity), 48000, 4), [0, 0, 0, 0]);
});
