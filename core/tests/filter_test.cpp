// Native behaviour tests of the filter and the two envelopes, through the C ABI only (the seam hosts use).
// Expected values come from the analytic response of a state-variable filter and from the envelope conventions of
// docs/patch-schema.md, never from the engine's own code.
#include <cmath>
#include <complex>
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
static constexpr double kPi = 3.14159265358979323846;

static void setP(ParamId id, float v) { llm_set_param(static_cast<int>(id), v); }

static double noteHz(int note) { return 440.0 * std::pow(2.0, (note - 69) / 12.0); }

// A steady sine voice through a wide-open, resonance-free filter: the output amplitude is the filter's gain.
static void freshEngine() {
  llm_init(kSr);
  llm_all_notes_off();
  setP(ParamId::ampEnv_attack, 0.5f);
  setP(ParamId::ampEnv_sustain, 100.0f);
  setP(ParamId::ampEnv_velocity, 0.0f);
  setP(ParamId::voice_level, kTestLevelDb);
  setP(ParamId::voice_drift, 0.0f);
  setP(ParamId::voice_panSpread, 0.0f);
  setP(ParamId::oscA_level, 100.0f);
  setP(ParamId::oscA_table, 0.0f);
  setP(ParamId::oscA_position, 0.0f);  // basic-shapes at 0 %: a pure sine
  setP(ParamId::filter_cutoff, 20000.0f);
  setP(ParamId::filter_resonance, 0.0f);
  setP(ParamId::filter_keytrack, 0.0f);
}

static std::vector<float> capture(float seconds) {
  static float l[kBlock], r[kBlock];
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  std::vector<float> out;
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    for (int i = 0; i < kBlock; ++i) out.push_back(l[i] / kTestUnit);
  }
  return out;
}

// Amplitude of the component at `hz`, Hann-windowed so that a non-integer number of cycles does not matter.
static double amplitudeAt(const std::vector<float>& x, double hz) {
  double re = 0.0, im = 0.0, wsum = 0.0;
  const double n = static_cast<double>(x.size());
  for (size_t i = 0; i < x.size(); ++i) {
    const double w = 0.5 - 0.5 * std::cos(2.0 * kPi * static_cast<double>(i) / n);
    const double ph = 2.0 * kPi * hz * static_cast<double>(i) / kSr;
    re += w * x[i] * std::cos(ph);
    im -= w * x[i] * std::sin(ph);
    wsum += w;
  }
  return 2.0 * std::sqrt(re * re + im * im) / wsum;
}

static double db(double gain) { return 20.0 * std::log10(gain); }

// Gain of a held note's sine through the filter as set up by the caller.
static double settledGain(int note, int velocity = 100) {
  llm_note_on(note, velocity);
  capture(0.3f);
  return amplitudeAt(capture(0.4f), noteHz(note));
}

// Analytic response of the filter: frequencies are warped by the bilinear transform exactly as the filter does.
using Cx = std::complex<double>;
static double warped(double hz, double cutoffHz) { return std::tan(kPi * hz / kSr) / std::tan(kPi * cutoffHz / kSr); }
static Cx denominator(Cx s, double k) { return s * s + k * s + 1.0; }
static double q(double resonancePercent) { return 0.5 * std::pow(50.0, resonancePercent / 100.0); }

static Cx stage(double hz, double cutoffHz, double qq, double morph /* 0..1 */) {
  const Cx s(0.0, warped(hz, cutoffHz));
  const double k = 1.0 / qq;
  const Cx d = denominator(s, k);
  const Cx lp = 1.0 / d, bp = k * s / d, hp = s * s / d;
  if (morph <= 0.5) return (1.0 - 2.0 * morph) * lp + 2.0 * morph * bp;
  return (2.0 - 2.0 * morph) * bp + (2.0 * morph - 1.0) * hp;
}

static void testLowPassTwelveDbOnePerOctave() {
  freshEngine();
  setP(ParamId::filter_cutoff, 1000.0f);
  const double g = settledGain(83);  // 987.8 Hz, about at the cutoff
  CHECK_ABS(db(g), db(std::abs(stage(noteHz(83), 1000.0, 0.5, 0.0))), 0.3);
  freshEngine();
  setP(ParamId::filter_cutoff, 1000.0f);
  const double high = settledGain(95);  // 1976 Hz
  CHECK_ABS(db(high), db(std::abs(stage(noteHz(95), 1000.0, 0.5, 0.0))), 0.3);
  freshEngine();
  setP(ParamId::filter_cutoff, 1000.0f);
  const double far = settledGain(107);  // 3951 Hz: about 24 dB down at 12 dB per octave
  CHECK_ABS(db(far), db(std::abs(stage(noteHz(107), 1000.0, 0.5, 0.0))), 0.3);
  CHECK(db(far) < -20.0);
}

static void testTwentyFourDbIsTwoCascadedStagesTheFirstAtFixedLowQ() {
  for (double res : {0.0, 60.0}) {
    freshEngine();
    setP(ParamId::filter_cutoff, 1000.0f);
    setP(ParamId::filter_resonance, static_cast<float>(res));
    setP(ParamId::filter_slope, 1.0f);
    const double g = settledGain(95);
    // The first stage ignores resonance (Q = 1/sqrt 2), the second follows it.
    const double expected = std::abs(stage(noteHz(95), 1000.0, 0.70710678, 0.0)) * std::abs(stage(noteHz(95), 1000.0, q(res), 0.0));
    CHECK_ABS(db(g), db(expected), 0.4);
  }
  freshEngine();
  setP(ParamId::filter_cutoff, 1000.0f);
  setP(ParamId::filter_slope, 1.0f);
  CHECK(db(settledGain(107)) < -42.0);  // about twice the 12 dB figure
}

static void testResonanceMapsExponentiallyToQ() {
  // At the cutoff a low-pass has gain Q: 0.5 at 0 %, 25 at 100 %, the geometric mean in between.
  const struct { float percent; double q; } cases[] = {{0.0f, 0.5}, {50.0f, 3.5355339}, {100.0f, 25.0}};
  for (const auto& c : cases) {
    freshEngine();
    setP(ParamId::filter_cutoff, 440.0f);
    setP(ParamId::filter_resonance, c.percent);
    setP(ParamId::voice_level, -24.0f);  // headroom for the resonant peak (the lowest level: with the oscillator at
    setP(ParamId::oscA_level, 25.118864f);  // 25.1 % the net gain is -24 dB, the capture undoes -12 dB of it)
    const double g = settledGain(69) * 15.848932;  // undo the rest: -24 dB net
    CHECK_ABS(db(g), db(c.q), 0.5);
  }
}

static void testMorphSweepsFromLowPassThroughBandPassToHighPass() {
  const float morphs[] = {0.0f, 25.0f, 50.0f, 75.0f, 100.0f};
  double previous = -1.0;
  for (float m : morphs) {
    freshEngine();
    setP(ParamId::filter_cutoff, 440.0f);
    setP(ParamId::filter_morph, m);
    const double g = settledGain(93);  // 1760 Hz, two octaves above the cutoff
    CHECK_ABS(db(g), db(std::abs(stage(noteHz(93), 440.0, 0.5, m / 100.0))), 0.3);
    if (m != 50.0f) CHECK(g > previous || previous < 0.0);
    previous = g;
  }
  // Band-pass is normalised to unity at the centre, whatever the resonance.
  freshEngine();
  setP(ParamId::filter_cutoff, 440.0f);
  setP(ParamId::filter_morph, 50.0f);
  setP(ParamId::filter_resonance, 80.0f);
  CHECK_ABS(settledGain(69), 1.0, 0.03);
}

static void testKeytrackMovesTheCutoffWithTheNote() {
  // Cutoff is the base at C4 (note 60). At 100 % one octave up in pitch is one octave up in cutoff, so a note
  // twelve semitones higher sees the same filter shape; at 0 % it does not.
  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_keytrack, 100.0f);
  const double low = settledGain(60);
  llm_all_notes_off();
  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_keytrack, 100.0f);
  const double high = settledGain(72);
  CHECK_ABS(db(high), db(low), 0.3);
  CHECK_ABS(db(low), db(std::abs(stage(noteHz(60), 100.0, 0.5, 0.0))), 0.3);

  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  const double flat = settledGain(72);
  CHECK_ABS(db(flat), db(std::abs(stage(noteHz(72), 100.0, 0.5, 0.0))), 0.3);

  freshEngine();  // half keytrack: cutoff moves half an octave per octave of pitch
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_keytrack, 50.0f);
  CHECK_ABS(db(settledGain(72)), db(std::abs(stage(noteHz(72), 100.0 * std::sqrt(2.0), 0.5, 0.0))), 0.3);
}

static void testVelocityMovesTheCutoff() {
  for (int vel : {127, 32}) {
    freshEngine();
    setP(ParamId::filter_cutoff, 200.0f);
    setP(ParamId::filter_velocity, 4.0f);
    const double cutoff = 200.0 * std::pow(2.0, 4.0 * vel / 127.0);
    CHECK_ABS(db(settledGain(60, vel)), db(std::abs(stage(noteHz(60), cutoff, 0.5, 0.0))), 0.4);
  }
  freshEngine();  // a negative amount closes the filter on hard hits
  setP(ParamId::filter_cutoff, 4000.0f);
  setP(ParamId::filter_velocity, -4.0f);
  CHECK_ABS(db(settledGain(84, 127)), db(std::abs(stage(noteHz(84), 4000.0 / 16.0, 0.5, 0.0))), 0.4);
}

static void testExtremeFilterSettingsStayFinite() {
  freshEngine();
  setP(ParamId::filter_cutoff, 20000.0f);
  setP(ParamId::filter_resonance, 100.0f);
  setP(ParamId::filter_envAmount, 8.0f);
  setP(ParamId::filter_keytrack, 100.0f);
  setP(ParamId::filter_slope, 1.0f);
  setP(ParamId::noise_level, 100.0f);
  llm_note_on(127, 127);
  bool finite = true;
  float peak = 0.0f;
  for (const float s : capture(0.5f)) {
    if (!std::isfinite(s)) finite = false;
    peak = std::fmax(peak, std::fabs(s));
  }
  CHECK(finite);
  CHECK(peak < 100.0f);
}

// ---- Envelopes -------------------------------------------------------------------------------------------------

// Peak of the output in consecutive windows of `ms`; with a sine voice at full level this is the envelope.
static std::vector<double> envelopeTrace(float seconds, float ms = 2.0f) {
  const std::vector<float> x = capture(seconds);
  const int w = static_cast<int>(ms * 0.001f * kSr);
  std::vector<double> out;
  for (size_t i = 0; i + static_cast<size_t>(w) <= x.size(); i += static_cast<size_t>(w)) {
    double p = 0.0;
    for (int j = 0; j < w; ++j) p = std::fmax(p, std::fabs(x[i + static_cast<size_t>(j)]));
    out.push_back(p);
  }
  return out;
}

static void testAttackIsRcShapedAndReachesFullLevelAtTheAttackTime() {
  freshEngine();
  setP(ParamId::ampEnv_attack, 100.0f);
  llm_note_on(84, 100);
  const std::vector<double> t = envelopeTrace(0.3f);  // 2 ms windows; index i ends at (i + 1) * 2 ms
  const auto rc = [](double ms) { return 1.3 * (1.0 - std::exp(-1.4663371 * ms / 100.0)); };
  CHECK_NEAR(t[9], rc(20.0), 0.03);   // fast at first: 0.33 at a fifth of the time
  CHECK_NEAR(t[24], rc(50.0), 0.03);  // 0.675 at half the time (linear would be 0.5)
  CHECK(t[49] >= 0.985);              // full level at 100 ms
  double top = 0.0;
  for (double v : t) top = std::fmax(top, v);
  CHECK(top <= 1.002);                // and never above it
  CHECK(t[20] < t[40] && t[40] < t[45]);
}

static void testDecayFallsToSustainInTheDecayTime() {
  freshEngine();
  setP(ParamId::ampEnv_decay, 400.0f);
  setP(ParamId::ampEnv_sustain, 50.0f);
  llm_note_on(84, 100);
  const std::vector<double> t = envelopeTrace(1.0f);
  // 99.9 % (-60 dB) of the distance to sustain is closed at `decay`; the attack (0.5 ms) is negligible here.
  CHECK_NEAR(t[49], 0.5 + 0.5 * std::pow(0.001, 100.0 / 400.0), 0.03);
  CHECK_NEAR(t[99], 0.5 + 0.5 * std::pow(0.001, 200.0 / 400.0), 0.03);
  CHECK_ABS(t[205], 0.5, 0.01);
  CHECK_ABS(t[480], 0.5, 0.002);
}

static void testReleaseFallsSixtyDbInTheReleaseTime() {
  freshEngine();
  setP(ParamId::ampEnv_release, 200.0f);
  llm_note_on(84, 100);
  capture(0.1f);
  llm_note_off(84);
  const std::vector<double> t = envelopeTrace(0.3f);
  // Windows end at (i + 1) * 2 ms; the output limiter's lookahead delays everything by 1.5 ms.
  const double lag = 1.5;
  CHECK_NEAR(t[24], std::pow(10.0, -3.0 * (50.0 - lag) / 200.0), 0.1 * 0.178);
  CHECK_NEAR(t[49], std::pow(10.0, -3.0 * (100.0 - lag) / 200.0), 0.1 * 0.0316);
  CHECK_ABS(t[99], std::pow(10.0, -3.0 * (200.0 - lag) / 200.0), 0.0004);  // -60 dB at the release time
}

static void testAmpEnvVelocityScalesLoudness() {
  // At 100 % the level is proportional to velocity; at 0 % velocity does nothing.
  freshEngine();
  setP(ParamId::ampEnv_velocity, 100.0f);
  llm_note_on(84, 127);
  const double full = envelopeTrace(0.05f).back();
  freshEngine();
  setP(ParamId::ampEnv_velocity, 100.0f);
  llm_note_on(84, 64);
  CHECK_NEAR(envelopeTrace(0.05f).back() / full, 64.0 / 127.0, 0.03);
  freshEngine();
  llm_note_on(84, 20);
  CHECK_NEAR(envelopeTrace(0.05f).back() / full, 1.0, 0.03);
}

// ---- Mod Env (observed through the cutoff it moves) ---------------------------------------------------------

// A 261.6 Hz sine through a low-pass at 100 Hz that the Mod Env opens by `amountOct`: the output peak per 4 ms
// window follows the envelope, via the analytic gain of the filter at the cutoff the envelope selects.
static double expectedGainAtEnv(double env, double amountOct) {
  return std::abs(stage(noteHz(60), 100.0 * std::pow(2.0, amountOct * env), 0.5, 0.0));
}

static void testModEnvDecaysTheCutoffInTheDecayTime() {
  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_envAmount, 3.0f);
  setP(ParamId::modEnv_attack, 0.5f);
  setP(ParamId::modEnv_decay, 400.0f);
  setP(ParamId::modEnv_sustain, 0.0f);
  llm_note_on(60, 100);
  const std::vector<double> t = envelopeTrace(0.6f, 4.0f);  // index i ends at (i + 1) * 4 ms
  CHECK_NEAR(t[24], expectedGainAtEnv(std::pow(0.001, 100.0 / 400.0), 3.0), 0.07 * 0.4);   // 100 ms
  CHECK_NEAR(t[49], expectedGainAtEnv(std::pow(0.001, 200.0 / 400.0), 3.0), 0.07 * 0.3);   // 200 ms
  CHECK_NEAR(t[99], expectedGainAtEnv(0.001, 3.0), 0.07 * 0.25);                           // 400 ms: sustain 0 = base cutoff
  CHECK(t[5] > t[24] && t[24] > t[49] && t[49] > t[99]);
}

static void testModEnvAttackRisesTowardsTheCutoffPeak() {
  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_envAmount, 3.0f);
  setP(ParamId::modEnv_attack, 200.0f);
  setP(ParamId::modEnv_decay, 20000.0f);
  setP(ParamId::modEnv_sustain, 100.0f);
  llm_note_on(60, 100);
  const std::vector<double> t = envelopeTrace(0.4f, 4.0f);
  const double rc50 = 1.3 * (1.0 - std::exp(-1.4663371 * 0.5));  // RC rise at half the attack time
  CHECK_NEAR(t[24], expectedGainAtEnv(rc50, 3.0), 0.07 * 0.6);   // 100 ms
  CHECK_NEAR(t[99], expectedGainAtEnv(1.0, 3.0), 0.07 * 0.9);    // full at 400 ms (attack 200 ms)
  CHECK_NEAR(t[49], expectedGainAtEnv(1.0, 3.0), 0.07 * 0.9);    // reached at the attack time
}

static void testModEnvReleaseFallsSixtyDbInTheReleaseTime() {
  freshEngine();
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::filter_envAmount, 3.0f);
  setP(ParamId::modEnv_attack, 0.5f);
  setP(ParamId::modEnv_decay, 1.0f);
  setP(ParamId::modEnv_sustain, 100.0f);
  setP(ParamId::modEnv_release, 400.0f);
  setP(ParamId::ampEnv_release, 30000.0f);  // the Amp Env barely moves meanwhile
  llm_note_on(60, 100);
  capture(0.3f);
  const double held = envelopeTrace(0.05f, 4.0f).back();
  CHECK_NEAR(held, expectedGainAtEnv(1.0, 3.0), 0.07 * 0.9);
  llm_note_off(60);
  const std::vector<double> t = envelopeTrace(0.5f, 4.0f);
  const auto ampFactor = [](double ms) { return std::pow(10.0, -3.0 * ms / 30000.0); };
  CHECK_NEAR(t[24], expectedGainAtEnv(std::pow(0.001, 100.0 / 400.0), 3.0) * ampFactor(100.0), 0.07 * 0.4);
  CHECK_NEAR(t[99], expectedGainAtEnv(0.001, 3.0) * ampFactor(400.0), 0.07 * 0.25);
}

static void testModEnvOnlyMovesTheCutoffByItsAmount() {
  freshEngine();  // envAmount 0: the Mod Env is inert
  setP(ParamId::filter_cutoff, 100.0f);
  setP(ParamId::modEnv_sustain, 100.0f);
  CHECK_NEAR(settledGain(60), std::abs(stage(noteHz(60), 100.0, 0.5, 0.0)), 0.04);
}

int main() {
  testLowPassTwelveDbOnePerOctave();
  testTwentyFourDbIsTwoCascadedStagesTheFirstAtFixedLowQ();
  testResonanceMapsExponentiallyToQ();
  testMorphSweepsFromLowPassThroughBandPassToHighPass();
  testKeytrackMovesTheCutoffWithTheNote();
  testVelocityMovesTheCutoff();
  testExtremeFilterSettingsStayFinite();
  testAttackIsRcShapedAndReachesFullLevelAtTheAttackTime();
  testDecayFallsToSustainInTheDecayTime();
  testReleaseFallsSixtyDbInTheReleaseTime();
  testAmpEnvVelocityScalesLoudness();
  testModEnvDecaysTheCutoffInTheDecayTime();
  testModEnvAttackRisesTowardsTheCutoffPeak();
  testModEnvReleaseFallsSixtyDbInTheReleaseTime();
  testModEnvOnlyMovesTheCutoffByItsAmount();
  return finish();
}
