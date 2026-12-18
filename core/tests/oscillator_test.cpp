// Native behaviour tests of the sound sources (Osc A, Osc B, FM, noise, Drift), through the C ABI only.
#include <cmath>
#include <cstring>
#include <string_view>
#include <vector>

#include "check.h"
#include "llm_synth.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kBlock = 128;
// The output limiter is always on: the tests run the voices 12 dB down so that nothing nears full scale, and the
// capture helpers undo that gain, so every expectation below is in unit-level terms.
static constexpr float kTestLevelDb = -12.0f;
static constexpr float kTestUnit = 0.25118864f;

static void setP(ParamId id, float v) { llm_set_param(static_cast<int>(id), v); }

static int tableIndex(const char* name) {
  for (int i = 0; i < kWavetableCount; ++i)
    if (std::string_view(kWavetableNames[i]) == name) return i;
  ++g_failures;
  return 0;
}

// A fresh engine with a steady voice: instant attack, full sustain, 0 dB voice level, 100 % velocity sensitivity
// off, so the output amplitude is exactly level x table.
static void freshEngine() {
  llm_init(kSr);
  llm_all_notes_off();
  setP(ParamId::ampEnv_attack, 0.1f);
  setP(ParamId::ampEnv_sustain, 100.0f);
  setP(ParamId::ampEnv_velocity, 0.0f);
  setP(ParamId::voice_level, kTestLevelDb);
  setP(ParamId::voice_drift, 0.0f);
  setP(ParamId::voice_panSpread, 0.0f);
  setP(ParamId::filter_cutoff, 20000.0f);  // the filter wide open and flat: these tests look at the sources alone
  setP(ParamId::filter_resonance, 0.0f);
  setP(ParamId::filter_keytrack, 0.0f);
  setP(ParamId::oscA_level, 100.0f);
  setP(ParamId::oscA_table, static_cast<float>(tableIndex("basic-shapes")));
  setP(ParamId::oscA_position, 0.0f);  // a pure sine
}

static std::vector<float> capture(float seconds) {
  static float l[kBlock], r[kBlock];
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  std::vector<float> out;
  out.reserve(static_cast<size_t>(blocks) * kBlock);
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    for (int i = 0; i < kBlock; ++i) out.push_back(l[i] / kTestUnit);
  }
  return out;
}

// Frequency from the interpolated rising zero crossings: accurate to a fraction of a cent over a few seconds.
static double measureHz(const std::vector<float>& x) {
  double first = -1.0, last = -1.0;
  int count = 0;
  for (size_t i = 1; i < x.size(); ++i) {
    if (x[i - 1] <= 0.0f && x[i] > 0.0f) {
      const double t = static_cast<double>(i - 1) + static_cast<double>(-x[i - 1]) / static_cast<double>(x[i] - x[i - 1]);
      if (first < 0.0) first = t;
      last = t;
      ++count;
    }
  }
  return count < 2 ? 0.0 : (count - 1) * static_cast<double>(kSr) / (last - first);
}

// Amplitude of the component at `hz` (a single-bin DFT).
static double amplitudeAt(const std::vector<float>& x, double hz) {
  double re = 0.0, im = 0.0;
  for (size_t n = 0; n < x.size(); ++n) {
    const double a = 2.0 * M_PI * hz * static_cast<double>(n) / kSr;
    re += x[n] * std::cos(a);
    im += x[n] * std::sin(a);
  }
  return 2.0 * std::sqrt(re * re + im * im) / static_cast<double>(x.size());
}

static double cents(double hz, double reference) { return 1200.0 * std::log2(hz / reference); }

static double rms(const std::vector<float>& x) {
  double s = 0.0;
  for (float v : x) s += static_cast<double>(v) * v;
  return std::sqrt(s / static_cast<double>(x.size()));
}

static double playedHz(int note) {
  llm_note_on(note, 100);
  capture(0.05f);
  return measureHz(capture(2.0f));
}

static void testOscATuningHonoursOctaveSemitoneAndFine() {
  freshEngine();
  CHECK_ABS(cents(playedHz(69), 440.0), 0.0, 0.5);
  freshEngine();
  setP(ParamId::oscA_octave, 1.0f);
  CHECK_ABS(cents(playedHz(69), 880.0), 0.0, 0.5);
  freshEngine();
  setP(ParamId::oscA_octave, -2.0f);
  CHECK_ABS(cents(playedHz(69), 110.0), 0.0, 0.5);
  freshEngine();
  setP(ParamId::oscA_semitone, 7.0f);
  CHECK_ABS(cents(playedHz(69), 440.0 * std::pow(2.0, 7.0 / 12.0)), 0.0, 0.5);
  freshEngine();
  setP(ParamId::oscA_fine, 50.0f);
  CHECK_ABS(cents(playedHz(69), 440.0) , 50.0, 0.7);
  freshEngine();
  setP(ParamId::oscA_octave, 1.0f);
  setP(ParamId::oscA_semitone, -12.0f);
  setP(ParamId::oscA_fine, -25.0f);
  CHECK_ABS(cents(playedHz(69), 440.0), -25.0, 0.7);
}

// Osc B is heard alone: Osc A off, Osc B at full level.
static void soloB() {
  freshEngine();
  setP(ParamId::oscA_level, 0.0f);
  setP(ParamId::oscB_level, 100.0f);
  setP(ParamId::oscB_fine, 0.0f);
  setP(ParamId::oscB_table, static_cast<float>(tableIndex("basic-shapes")));
  setP(ParamId::oscB_position, 0.0f);
}

static void testOscBHonoursTuningAndLevel() {
  soloB();
  CHECK_ABS(cents(playedHz(69), 440.0), 0.0, 0.5);
  soloB();
  setP(ParamId::oscB_octave, -1.0f);
  CHECK_ABS(cents(playedHz(69), 220.0), 0.0, 0.5);
  soloB();
  setP(ParamId::oscB_semitone, 12.0f);
  setP(ParamId::oscB_octave, 0.0f);
  CHECK_ABS(cents(playedHz(60), 523.2511306), 0.0, 0.5);
  soloB();
  setP(ParamId::oscB_fine, 7.0f);
  CHECK_ABS(cents(playedHz(69), 440.0), 7.0, 0.7);
  // Level scales linearly; 0 is off.
  soloB();
  llm_note_on(69, 100);
  capture(0.05f);
  const double full = rms(capture(0.2f));
  setP(ParamId::oscB_level, 50.0f);
  capture(0.05f);
  CHECK_NEAR(rms(capture(0.2f)) / full, 0.5, 0.02);
  setP(ParamId::oscB_level, 0.0f);
  capture(0.05f);
  CHECK(rms(capture(0.1f)) < 1e-6);
}

static void testOscAAndBMix() {
  freshEngine();
  setP(ParamId::oscB_level, 100.0f);
  setP(ParamId::oscB_fine, 0.0f);
  setP(ParamId::oscB_table, static_cast<float>(tableIndex("basic-shapes")));
  setP(ParamId::oscB_position, 0.0f);
  setP(ParamId::oscB_octave, 1.0f);  // A at 440, B at 880, both unit sines
  llm_note_on(69, 100);
  capture(0.05f);
  const std::vector<float> x = capture(1.0f);
  CHECK_NEAR(amplitudeAt(x, 440.0), 1.0, 0.01);
  CHECK_NEAR(amplitudeAt(x, 880.0), 1.0, 0.01);
}

static void testTableAndPositionSelectTheSpectrum() {
  // Each oscillator reads its own table at its own position.
  const int harmonics = tableIndex("harmonics");
  for (int osc = 0; osc < 2; ++osc) {
    freshEngine();
    if (osc == 1) {
      setP(ParamId::oscA_level, 0.0f);
      setP(ParamId::oscB_level, 100.0f);
      setP(ParamId::oscB_fine, 0.0f);
    }
    setP(osc == 0 ? ParamId::oscA_table : ParamId::oscB_table, static_cast<float>(harmonics));
    const ParamId pos = osc == 0 ? ParamId::oscA_position : ParamId::oscB_position;
    llm_note_on(57, 100);  // 220 Hz
    setP(pos, 0.0f);
    capture(0.05f);
    const std::vector<float> dull = capture(1.0f);
    setP(pos, 100.0f);
    capture(0.05f);
    const std::vector<float> bright = capture(1.0f);
    CHECK(amplitudeAt(dull, 440.0) < 0.01);       // fundamental only
    CHECK(amplitudeAt(dull, 220.0) > 0.9);
    CHECK(amplitudeAt(bright, 440.0) > 0.1);      // saw-like: the second harmonic is there
    CHECK(amplitudeAt(bright, 1100.0) > 0.05);
  }
}

// Bessel function of the first kind by its integral definition: an independent source for the FM spectrum.
static double besselJ(int n, double x) {
  const int steps = 4000;
  double sum = 0.0;
  for (int i = 0; i < steps; ++i) {
    const double tau = M_PI * (i + 0.5) / steps;
    sum += std::cos(n * tau - x * std::sin(tau));
  }
  return sum / steps;
}

// Osc B (a sine at the same pitch) phase-modulates Osc A (a sine): sin(t + beta sin t) has harmonic h at |J(h-1) + (-1)^h J(h+1)| (Jacobi-Anger, both sidebands folded onto it).
static void checkFmSpectrum(float fmPercent, double beta) {
  freshEngine();
  setP(ParamId::oscB_level, 0.0f);  // B is silent in the mix: only its modulation is heard
  setP(ParamId::oscB_fine, 0.0f);
  setP(ParamId::oscB_table, static_cast<float>(tableIndex("basic-shapes")));
  setP(ParamId::oscB_position, 0.0f);
  setP(ParamId::oscA_fm, fmPercent);
  llm_note_on(45, 100);  // 110 Hz: harmonics well below Nyquist
  capture(0.05f);
  const std::vector<float> x = capture(1.0f);
  for (int h = 1; h <= 6; ++h) {
    const double expected = besselJ(h - 1, beta) + ((h % 2) ? -1.0 : 1.0) * besselJ(h + 1, beta);
    CHECK_ABS(amplitudeAt(x, 110.0 * h), std::fabs(expected), 0.01);
  }
}

static void testFmIndexAt100PercentIs2Pi() {
  checkFmSpectrum(100.0f, 2.0 * M_PI);
  checkFmSpectrum(50.0f, M_PI);
  checkFmSpectrum(0.0f, 0.0);
}

static void testFmIsInaudibleOnItsOwnWhenBothLevelsAreZero() {
  freshEngine();
  setP(ParamId::oscA_level, 0.0f);
  setP(ParamId::oscB_level, 0.0f);
  setP(ParamId::oscA_fm, 100.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  CHECK(rms(capture(0.1f)) < 1e-6);
}

// Noise is heard alone: both oscillators off, the voice held.
static void soloNoise(float level, float color) {
  freshEngine();
  setP(ParamId::oscA_level, 0.0f);
  setP(ParamId::oscB_level, 0.0f);
  setP(ParamId::noise_level, level);
  setP(ParamId::noise_color, color);
}

static double lag1Correlation(const std::vector<float>& x) {
  double num = 0.0, den = 0.0;
  for (size_t i = 1; i < x.size(); ++i) {
    num += static_cast<double>(x[i]) * x[i - 1];
    den += static_cast<double>(x[i]) * x[i];
  }
  return num / den;
}

static void testNoiseLevelScalesAndZeroIsSilent() {
  soloNoise(0.0f, 0.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  CHECK(rms(capture(0.2f)) == 0.0);
  soloNoise(100.0f, 0.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  const std::vector<float> full = capture(0.5f);
  const double fullRms = rms(full);
  CHECK(fullRms > 0.3 && fullRms < 1.0);
  for (float v : full) CHECK(std::isfinite(v));
  setP(ParamId::noise_level, 25.0f);
  capture(0.05f);
  CHECK_NEAR(rms(capture(0.5f)) / fullRms, 0.25, 0.05);
}

static void testNoiseColourTiltsTheSpectrum() {
  soloNoise(100.0f, 0.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  const double white = lag1Correlation(capture(0.5f));  // white: uncorrelated
  soloNoise(100.0f, -100.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  const std::vector<float> dark = capture(0.5f);
  soloNoise(100.0f, 100.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  const std::vector<float> thin = capture(0.5f);
  soloNoise(100.0f, -50.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  const double halfDark = lag1Correlation(capture(0.5f));
  // The filter at its widest (20 kHz, a 12 dB low-pass) still correlates white noise a little at 48 kHz: 0.3.
  CHECK_ABS(white, 0.3, 0.05);
  CHECK(lag1Correlation(dark) > 0.9);              // dark/rumbling: energy in the lows
  CHECK(lag1Correlation(thin) < white - 0.3);      // thin/hissy: energy in the highs
  CHECK(halfDark > 0.2 && halfDark < lag1Correlation(dark));
  // Colour changes the tilt, not the loudness: all stay in the same order of magnitude.
  CHECK(rms(dark) > 0.3 && rms(dark) < 3.0);
  CHECK(rms(thin) > 0.3 && rms(thin) < 3.0);
}

static void testNoiseIsDeterministicAndDiffersBetweenVoices() {
  soloNoise(100.0f, 0.0f);
  llm_note_on(60, 100);
  const std::vector<float> first = capture(0.1f);
  soloNoise(100.0f, 0.0f);
  llm_note_on(60, 100);
  const std::vector<float> again = capture(0.1f);
  CHECK(first == again);  // native and WASM must render the same samples
  soloNoise(100.0f, 0.0f);
  llm_note_on(60, 100);
  capture(0.05f);
  llm_note_off(60);
  capture(1.0f);
  llm_note_on(60, 100);  // the same slot again, a later note: another noise sequence
  const std::vector<float> later = capture(0.1f);
  CHECK(first != later);
}

// Pitch of a held A4 in cents against 440 Hz, measured in windows of a quarter second.
static std::vector<double> pitchTrack(float seconds) {
  std::vector<double> track;
  for (int i = 0; i < static_cast<int>(seconds * 4.0f); ++i) track.push_back(cents(measureHz(capture(0.25f)), 440.0));
  return track;
}

static double spread(const std::vector<double>& t) {
  double lo = t[0], hi = t[0];
  for (double v : t) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return hi - lo;
}

static void testDriftIsZeroWhenOffAndWandersSlowlyInCentsWhenOn() {
  freshEngine();
  llm_note_on(69, 100);
  capture(0.05f);
  CHECK(spread(pitchTrack(6.0f)) < 0.3);  // drift 0: dead steady

  freshEngine();
  setP(ParamId::voice_drift, 30.0f);
  llm_note_on(69, 100);
  capture(0.05f);
  const std::vector<double> wander = pitchTrack(24.0f);
  CHECK(spread(wander) > 8.0);    // it moves, by a good part of the setting
  CHECK(spread(wander) < 70.0);   // and stays inside the +-30 ct of the parameter (with measurement slack)
  // Slow: neighbouring quarter seconds differ by well under the whole excursion.
  double maxStep = 0.0;
  for (size_t i = 1; i < wander.size(); ++i) maxStep = std::fmax(maxStep, std::fabs(wander[i] - wander[i - 1]));
  CHECK(maxStep < 12.0);

  // A smaller setting wanders less.
  freshEngine();
  setP(ParamId::voice_drift, 3.0f);
  llm_note_on(69, 100);
  capture(0.05f);
  CHECK(spread(pitchTrack(24.0f)) < spread(wander) * 0.4);
}

static void testDriftIsIndependentPerVoice() {
  // Two A4 voices with different drift seeds beat against each other: the sum is not a steady sine.
  freshEngine();
  setP(ParamId::voice_drift, 30.0f);
  llm_note_on(69, 100);
  llm_note_on(69, 100);
  capture(0.05f);
  double lo = 1e9, hi = 0.0;
  for (int i = 0; i < 80; ++i) {  // eighths of a second over ten seconds
    const double a = amplitudeAt(capture(0.125f), 440.0);
    lo = std::fmin(lo, a);
    hi = std::fmax(hi, a);
  }
  CHECK(hi > 1.6);          // sometimes in phase (two unit sines add up to 2)
  CHECK(lo < hi - 0.5);     // and the beating moves: the voices are not locked together

  freshEngine();
  llm_note_on(69, 100);
  llm_note_on(69, 100);
  capture(0.05f);
  CHECK(amplitudeAt(capture(1.0f), 440.0) > 1.99);  // without drift the two voices are identical
}

// Fraction of the energy (dB) that is not on a harmonic of `hz`: aliases and interpolation noise. Hann-windowed DFT.
static double inharmonicDb(const std::vector<float>& x, double hz) {
  const int n = static_cast<int>(x.size());
  const double binHz = static_cast<double>(kSr) / n;
  double total = 0.0, harmonic = 0.0;
  for (int k = 1; k < n / 2; ++k) {
    double re = 0.0, im = 0.0;
    for (int i = 0; i < n; ++i) {
      const double w = 0.5 - 0.5 * std::cos(2.0 * M_PI * i / n);
      const double a = 2.0 * M_PI * k * i / n;
      re += w * x[static_cast<size_t>(i)] * std::cos(a);
      im += w * x[static_cast<size_t>(i)] * std::sin(a);
    }
    const double power = re * re + im * im;
    total += power;
    const double h = std::round(k * binHz / hz);
    if (h >= 1.0 && std::fabs(k * binHz - h * hz) < 4.0 * binHz) harmonic += power;
  }
  return 10.0 * std::log10((total - harmonic) / total);
}

static void testHighNotesAreBandLimitedByTheMipMaps() {
  // A saw (50 % of basic-shapes) at C8 (4186 Hz) has partials up to 256 x f0 = 1 MHz in mip 0: unfiltered it would
  // fold back as inharmonic aliases. The mip maps keep only the harmonics below Nyquist.
  for (int note : {96, 108, 117}) {
    freshEngine();
    setP(ParamId::oscA_position, 50.0f);
    llm_note_on(note, 100);
    capture(0.05f);
    const std::vector<float> x = capture(2048.0f / kSr);
    const double hz = 440.0 * std::pow(2.0, (note - 69) / 12.0);
    CHECK(inharmonicDb(x, hz) < -40.0);  // about -46 dB with the mip maps (the interpolation), about -10 dB without
  }
}

int main() {
  testHighNotesAreBandLimitedByTheMipMaps();
  testDriftIsZeroWhenOffAndWandersSlowlyInCentsWhenOn();
  testDriftIsIndependentPerVoice();
  testNoiseLevelScalesAndZeroIsSilent();
  testNoiseColourTiltsTheSpectrum();
  testNoiseIsDeterministicAndDiffersBetweenVoices();
  testFmIndexAt100PercentIs2Pi();
  testFmIsInaudibleOnItsOwnWhenBothLevelsAreZero();
  testOscATuningHonoursOctaveSemitoneAndFine();
  testOscBHonoursTuningAndLevel();
  testOscAAndBMix();
  testTableAndPositionSelectTheSpectrum();
  return finish();
}
