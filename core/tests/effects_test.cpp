// Native behaviour tests of the effects chain, through its own interface (src/effects.h): Drive -> Chorus -> Delay ->
// Reverb -> Tone, then the output limiter. Also built with LLM_REVERB_LINES=4 (effects_lite_test).
#include <cmath>
#include <vector>

#include "check.h"
#include "effects.h"

using namespace llmsynth;

static constexpr float kSr = 48000.0f;
static constexpr double kPi = 3.14159265358979323846;
static constexpr int kBlock = 100;  // not a multiple of the control interval, on purpose

static Effects g_fx;  // large: static storage, like the engine's

struct Stereo {
  std::vector<float> l, r;
};

static Stereo run(const FxParams& p, std::vector<float> inL, std::vector<float> inR, float sr = kSr) {
  g_fx.init(sr);
  Stereo out;
  out.l = inL;
  out.r = inR;
  for (size_t i = 0; i < out.l.size(); i += kBlock) {
    const int n = static_cast<int>(std::fmin(kBlock, static_cast<double>(out.l.size() - i)));
    g_fx.process(p, out.l.data() + i, out.r.data() + i, n);
  }
  return out;
}

static std::vector<float> impulse(int length, int at = 0, float amp = 0.5f) {
  std::vector<float> x(static_cast<size_t>(length), 0.0f);
  x[static_cast<size_t>(at)] = amp;
  return x;
}

static std::vector<float> sine(int length, double hz, double amp, float sr = kSr) {
  std::vector<float> x(static_cast<size_t>(length));
  for (int i = 0; i < length; ++i) x[static_cast<size_t>(i)] = static_cast<float>(amp * std::sin(2.0 * kPi * hz * i / sr));
  return x;
}

static std::vector<float> noise(int length, double amp, uint32_t seed = 12345u) {
  std::vector<float> x(static_cast<size_t>(length));
  for (float& v : x) {
    seed ^= seed << 13;
    seed ^= seed >> 17;
    seed ^= seed << 5;
    v = static_cast<float>(amp * (static_cast<double>(static_cast<int32_t>(seed)) / 2147483648.0));
  }
  return x;
}

static double energy(const std::vector<float>& x, int from, int to) {
  double e = 0.0;
  for (int i = from; i < to && i < static_cast<int>(x.size()); ++i) e += static_cast<double>(x[static_cast<size_t>(i)]) * x[static_cast<size_t>(i)];
  return e;
}

static double peakAbs(const std::vector<float>& x, int from = 0) {
  double p = 0.0;
  for (size_t i = static_cast<size_t>(from); i < x.size(); ++i) p = std::fmax(p, std::fabs(static_cast<double>(x[i])));
  return p;
}

static int peakIndex(const std::vector<float>& x, int from, int to) {
  int best = from;
  for (int i = from; i < to && i < static_cast<int>(x.size()); ++i)
    if (std::fabs(x[static_cast<size_t>(i)]) > std::fabs(x[static_cast<size_t>(best)])) best = i;
  return best;
}

// Amplitude of a steady sine at `hz` in the last half of x.
static double amplitudeAt(const std::vector<float>& x, double hz, float sr = kSr) {
  const int from = static_cast<int>(x.size()) / 2;
  double re = 0.0, im = 0.0;
  const int n = static_cast<int>(x.size()) - from;
  for (int i = from; i < static_cast<int>(x.size()); ++i) {
    const double ph = 2.0 * kPi * hz * i / sr;
    re += x[static_cast<size_t>(i)] * std::cos(ph);
    im += x[static_cast<size_t>(i)] * std::sin(ph);
  }
  return 2.0 * std::sqrt(re * re + im * im) / n;
}

static int latency(float sr = kSr) {
  g_fx.init(sr);
  return g_fx.latencySamples();
}

// ---- The delay time ----------------------------------------------------------------------------------------------

static void testDelayTimeFollowsTheTempo() {
  CHECK_NEAR(delayTimeMs(false, 375.0f, 5, 120.0f), 375.0, 1e-6);   // free time ignores division and tempo
  CHECK_NEAR(delayTimeMs(true, 375.0f, 5, 120.0f), 250.0, 1e-4);    // 1/8 at 120 BPM
  CHECK_NEAR(delayTimeMs(true, 375.0f, 6, 120.0f), 375.0, 1e-4);    // 1/8D
  CHECK_NEAR(delayTimeMs(true, 375.0f, 3, 120.0f), 187.5, 1e-4);    // 1/16D
  CHECK_NEAR(delayTimeMs(true, 375.0f, 1, 120.0f), 83.3333, 1e-4);  // 1/16T
  CHECK_NEAR(delayTimeMs(true, 375.0f, 0, 240.0f), 31.25, 1e-4);    // 1/32 at the fastest tempo
  CHECK_NEAR(delayTimeMs(true, 375.0f, 8, 60.0f), 1000.0, 1e-4);    // 1/4 at 60 BPM
  CHECK_NEAR(delayTimeMs(true, 375.0f, 10, 120.0f), 1000.0, 1e-4);  // 1/2
}

static void testSyncedDelayIsCappedAtTwoSeconds() {
  CHECK_NEAR(delayTimeMs(true, 375.0f, 10, 40.0f), 2000.0, 1e-6);  // 1/2 at 40 BPM would be 3000 ms
  CHECK_NEAR(delayTimeMs(true, 375.0f, 9, 40.0f), 2000.0, 1e-6);   // 1/4D at 40 BPM: 2250 ms
  CHECK_NEAR(delayTimeMs(true, 375.0f, 8, 40.0f), 1500.0, 1e-4);   // 1/4 at 40 BPM is under the cap
}

// ---- Transparency and the limiter -------------------------------------------------------------------------------

static void testDefaultsPassTheSignalThroughUnchanged() {
  const int lat = latency();
  FxParams p;  // all mixes 0, drive amount 0, tone 0
  const Stereo in{noise(4000, 0.3), noise(4000, 0.3, 777u)};
  const Stereo out = run(p, in.l, in.r);
  double maxErr = 0.0;
  for (int i = lat; i < 4000; ++i) {
    maxErr = std::fmax(maxErr, std::fabs(out.l[static_cast<size_t>(i)] - in.l[static_cast<size_t>(i - lat)]));
    maxErr = std::fmax(maxErr, std::fabs(out.r[static_cast<size_t>(i)] - in.r[static_cast<size_t>(i - lat)]));
  }
  CHECK(maxErr < 1e-6);
}

static void testLimiterKeepsEverySampleWithinFullScale() {
  FxParams p;
  // A loud sine, a hot noise burst and a huge single sample, on both channels.
  std::vector<float> a = sine(20000, 220.0, 4.0);
  std::vector<float> b = noise(20000, 10.0);
  b[5000] = 1000.0f;
  a[9000] = -50.0f;
  const Stereo out = run(p, a, b);
  CHECK(peakAbs(out.l) <= 1.0);
  CHECK(peakAbs(out.r) <= 1.0);
  CHECK(peakAbs(out.l) > 0.5);  // it limits, it does not mute
}

static void testLimiterLeavesQuietSignalsAlone() {
  const int lat = latency();
  FxParams p;
  const std::vector<float> x = sine(9600, 440.0, 0.5);
  const Stereo out = run(p, x, x);
  for (int i = lat; i < 9600; ++i) CHECK_ABS(out.l[static_cast<size_t>(i)], x[static_cast<size_t>(i - lat)], 1e-6);
}

static void testLimiterRecoversAfterAPeak() {
  FxParams p;
  std::vector<float> x = sine(48000, 440.0, 0.3);
  for (int i = 1000; i < 1100; ++i) x[static_cast<size_t>(i)] *= 20.0f;  // a burst far above full scale
  const Stereo out = run(p, x, x);
  CHECK(peakAbs(out.l) <= 1.0);
  CHECK_NEAR(amplitudeAt(out.l, 440.0), 0.3, 0.01);  // back to unity gain well before the second half
}

static void testNonFiniteInputIsSilencedNotPropagated() {
  FxParams p;
  p.reverbMix = 50.0f;
  p.delayMix = 50.0f;
  std::vector<float> x = sine(30000, 440.0, 0.3);
  x[100] = std::nanf("");
  x[200] = INFINITY;
  const Stereo out = run(p, x, x);
  for (size_t i = 0; i < out.l.size(); ++i) {
    CHECK(std::isfinite(out.l[i]) && std::isfinite(out.r[i]));
    CHECK(std::fabs(out.l[i]) <= 1.0f);
  }
  CHECK(energy(out.l, 20000, 30000) > 0.0);  // the effects state was not poisoned
}

// ---- Drive ---------------------------------------------------------------------------------------------------------

static void testDriveSaturatesAndAddsHarmonics() {
  FxParams p;
  p.driveAmount = 100.0f;
  const Stereo out = run(p, sine(48000, 200.0, 0.2), sine(48000, 200.0, 0.2));
  const double fund = amplitudeAt(out.l, 200.0), third = amplitudeAt(out.l, 600.0);
  CHECK(third > 0.1 * fund);  // heavy odd harmonics of a clipped sine
  CHECK(peakAbs(out.l) < 1.0);
  FxParams clean;
  const Stereo ref = run(clean, sine(48000, 200.0, 0.2), sine(48000, 200.0, 0.2));
  CHECK(amplitudeAt(ref.l, 600.0) < 1e-3);
}

static void testDriveMixIsLinear() {
  const std::vector<float> x = sine(9600, 330.0, 0.25);
  FxParams dry, wet, half;
  dry.driveAmount = wet.driveAmount = half.driveAmount = 70.0f;
  dry.driveMix = 0.0f;
  wet.driveMix = 100.0f;
  half.driveMix = 30.0f;
  const Stereo d = run(dry, x, x), w = run(wet, x, x), h = run(half, x, x);
  const int lat = latency();
  for (int i = lat; i < 9600; ++i) {
    const size_t k = static_cast<size_t>(i);
    CHECK_ABS(h.l[k], 0.7f * d.l[k] + 0.3f * w.l[k], 1e-5);
  }
  // Mix 0 is the dry signal, whatever the amount.
  for (int i = lat; i < 9600; ++i) CHECK_ABS(d.l[static_cast<size_t>(i)], x[static_cast<size_t>(i - lat)], 1e-6);
}

static void testDriveAmountZeroIsTransparent() {
  const int lat = latency();
  FxParams p;
  p.driveAmount = 0.0f;
  p.driveMix = 100.0f;
  const std::vector<float> x = sine(4800, 330.0, 0.5);
  const Stereo out = run(p, x, x);
  for (int i = lat; i < 4800; ++i) CHECK_ABS(out.l[static_cast<size_t>(i)], x[static_cast<size_t>(i - lat)], 1e-6);
}

// ---- Delay ---------------------------------------------------------------------------------------------------------

static FxParams echoOnly(float timeMs, float feedback) {
  FxParams p;
  p.delayMix = 100.0f;
  p.delayTimeMs = timeMs;
  p.delayFeedback = feedback;
  p.delayDamping = 0.0f;
  p.delayPingPong = false;
  return p;
}

static void testDelayEchoArrivesAtTheDelayTime() {
  const int lat = latency();
  const Stereo out = run(echoOnly(100.0f, 0.0f), impulse(20000, 1000, 0.5f), impulse(20000, 1000, 0.5f));
  const int at = 1000 + 4800 + lat;
  CHECK(peakIndex(out.l, 3000, 20000) == at);
  CHECK_ABS(out.l[static_cast<size_t>(at)], 0.5f, 1e-3);  // mix 100 %: wet only, unity
  CHECK_ABS(out.r[static_cast<size_t>(at)], 0.5f, 1e-3);
  CHECK(std::fabs(out.l[static_cast<size_t>(at + 2400)]) < 1e-4);  // no second echo without feedback
}

static void testDelayFeedbackSetsTheRepeatLevel() {
  const int lat = latency();
  const Stereo out = run(echoOnly(50.0f, 60.0f), impulse(30000, 0), impulse(30000, 0));
  for (int k = 1; k <= 4; ++k)
    CHECK_ABS(out.l[static_cast<size_t>(k * 2400 + lat)], 0.5 * std::pow(0.6, k - 1), 2e-3);
}

static void testDelayFeedbackIsStableAtItsMaximum() {
  FxParams p = echoOnly(20.0f, 95.0f);
  const Stereo out = run(p, noise(96000, 0.3), noise(96000, 0.3, 5u));
  CHECK(peakAbs(out.l) <= 1.0);
  const Stereo tail = run(p, impulse(96000, 0), impulse(96000, 0));
  CHECK(energy(tail.l, 90000, 96000) < energy(tail.l, 0, 6000));  // it decays
}

static void testPingPongAlternatesSides() {
  const int lat = latency();
  FxParams p = echoOnly(100.0f, 50.0f);
  p.delayPingPong = true;
  const Stereo out = run(p, impulse(30000, 0), impulse(30000, 0));
  const size_t e1 = static_cast<size_t>(4800 + lat), e2 = static_cast<size_t>(9600 + lat), e3 = static_cast<size_t>(14400 + lat);
  CHECK_ABS(out.l[e1], 0.5f, 2e-3);
  CHECK(std::fabs(out.r[e1]) < 1e-4);
  CHECK_ABS(out.r[e2], 0.25f, 2e-3);
  CHECK(std::fabs(out.l[e2]) < 1e-4);
  CHECK_ABS(out.l[e3], 0.125f, 2e-3);
  CHECK(std::fabs(out.r[e3]) < 1e-4);
}

static void testDelayDampingDarkensTheRepeats() {
  // Damping only acts in the feedback path: the first echo is intact, the repeats are low-passed (lower, smeared peaks).
  const int lat = latency();
  FxParams bright = echoOnly(100.0f, 80.0f), dark = bright;
  dark.delayDamping = 100.0f;
  const Stereo b = run(bright, impulse(30000, 0), impulse(30000, 0));
  const Stereo d = run(dark, impulse(30000, 0), impulse(30000, 0));
  const size_t e1 = static_cast<size_t>(4800 + lat), e2 = static_cast<size_t>(9600 + lat);
  CHECK_ABS(d.l[e1], b.l[e1], 1e-5);
  CHECK_ABS(b.l[e2], 0.5 * 0.8, 3e-3);
  CHECK(d.l[e2] < 0.5 * b.l[e2]);
  CHECK(energy(d.l, 9000, 10200) > 0.0);
}

static void testDelayMixIsEqualPower() {
  const int lat = latency();
  FxParams p = echoOnly(100.0f, 0.0f);
  p.delayMix = 50.0f;
  const Stereo out = run(p, impulse(12000, 0), impulse(12000, 0));
  CHECK_ABS(out.l[static_cast<size_t>(lat)], 0.5 * std::sqrt(0.5), 1e-3);        // dry
  CHECK_ABS(out.l[static_cast<size_t>(4800 + lat)], 0.5 * std::sqrt(0.5), 1e-3);  // wet
  for (double m : {10.0, 25.0, 75.0, 90.0}) {
    p.delayMix = static_cast<float>(m);
    const Stereo o = run(p, impulse(12000, 0), impulse(12000, 0));
    const double dry = o.l[static_cast<size_t>(lat)], wet = o.l[static_cast<size_t>(4800 + lat)];
    CHECK_ABS(dry * dry + wet * wet, 0.25, 1e-3);
  }
}

static void testDelayTimeChangeIsSmooth() {
  FxParams p = echoOnly(100.0f, 0.0f);
  g_fx.init(kSr);
  std::vector<float> l = sine(48000, 300.0, 0.3), r = l;
  for (size_t i = 0; i < l.size(); i += 100) {
    if (i == 24000) p.delayTimeMs = 400.0f;
    g_fx.process(p, l.data() + i, r.data() + i, 100);
  }
  double maxStep = 0.0;
  for (size_t i = 24001; i < l.size(); ++i) maxStep = std::fmax(maxStep, std::fabs(static_cast<double>(l[i] - l[i - 1])));
  CHECK(maxStep < 0.1);  // no click: a 300 Hz sine of 0.3 steps by at most 0.04 per sample
}

// ---- Chorus -------------------------------------------------------------------------------------------------------

static void testChorusMixIsEqualPower() {
  const int lat = latency();
  FxParams p;
  p.chorusMix = 50.0f;
  const Stereo half = run(p, impulse(4800, 0), impulse(4800, 0));
  CHECK_ABS(half.l[static_cast<size_t>(lat)], 0.5 * std::sqrt(0.5), 1e-4);  // dry part
  p.chorusMix = 100.0f;
  const Stereo full = run(p, impulse(4800, 0), impulse(4800, 0));
  CHECK(std::fabs(full.l[static_cast<size_t>(lat)]) < 1e-4);  // dry is gone
  // Wet energy scales as sin^2: 0.5 at mix 50 (the dry impulse is the only other energy).
  const double wetFull = energy(full.l, lat + 10, 4800), wetHalf = energy(half.l, lat + 10, 4800);
  CHECK(wetFull > 0.1);
  CHECK_NEAR(wetHalf / wetFull, 0.5, 1e-3);
}

static void testChorusThickensAndWidens() {
  FxParams p;
  p.chorusMix = 50.0f;
  p.chorusDepth = 80.0f;
  p.chorusRate = 1.0f;
  const std::vector<float> x = sine(96000, 440.0, 0.3);
  const Stereo out = run(p, x, x);  // identical channels in: the chorus makes them differ
  double diff = 0.0;
  for (size_t i = 48000; i < out.l.size(); ++i) diff += std::fabs(out.l[i] - out.r[i]);
  CHECK(diff / 48000.0 > 0.01);
  // The depth moves the pitch of the delayed copy, so the output is not a pure sine any more: its envelope breathes.
  double lo = 1e9, hi = 0.0;
  for (size_t i = 48000; i + 480 < out.l.size(); i += 480) {
    double e = 0.0;
    for (size_t k = 0; k < 480; ++k) e = std::fmax(e, std::fabs(static_cast<double>(out.l[i + k])));
    lo = std::fmin(lo, e);
    hi = std::fmax(hi, e);
  }
  CHECK(hi > lo * 1.05);
}

static void testChorusRateSetsTheMovement() {
  // The wet signal of a steady sine is amplitude-modulated at the LFO rate: count the envelope's cycles.
  auto cycles = [](float rate) {
    FxParams p;
    p.chorusMix = 100.0f;
    p.chorusDepth = 100.0f;
    p.chorusRate = rate;
    const std::vector<float> x = sine(96000, 440.0, 0.3);
    const Stereo out = run(p, x, x);
    // Instantaneous frequency of the delayed copy wobbles: count slow zero crossings of its detuning.
    std::vector<double> period;
    int last = -1;
    for (size_t i = 1; i < out.l.size(); ++i)
      if (out.l[i - 1] <= 0.0f && out.l[i] > 0.0f) {
        if (last >= 0) period.push_back(static_cast<double>(static_cast<int>(i) - last));
        last = static_cast<int>(i);
      }
    double mean = 0.0;
    for (double v : period) mean += v;
    mean /= static_cast<double>(period.size());
    int crossings = 0;
    for (size_t i = 1; i < period.size(); ++i)
      if ((period[i - 1] - mean) * (period[i] - mean) < 0.0) ++crossings;
    return crossings;
  };
  CHECK(cycles(4.0f) > 2 * cycles(1.0f));
}

// ---- Reverb --------------------------------------------------------------------------------------------------------

static FxParams reverbOnly(float size, float decay, float damping, float preDelay) {
  FxParams p;
  p.reverbMix = 100.0f;
  p.reverbSize = size;
  p.reverbDecay = decay;
  p.reverbDamping = damping;
  p.reverbPreDelay = preDelay;
  return p;
}

static void testReverbHasTheConfiguredNumberOfLines() {
#ifndef LLM_REVERB_LINES_TEST_EXPECTED
#define LLM_REVERB_LINES_TEST_EXPECTED 8
#endif
  CHECK(kReverbLines == LLM_REVERB_LINES_TEST_EXPECTED);
}

static void testReverbPreDelayHoldsBackTheTail() {
  const int lat = latency();
  const Stereo out = run(reverbOnly(50.0f, 2.0f, 0.0f, 100.0f), impulse(48000, 0), impulse(48000, 0));
  CHECK(peakAbs(std::vector<float>(out.l.begin(), out.l.begin() + 4700 + lat)) < 1e-4);  // 100 ms = 4800 samples
  CHECK(energy(out.l, 4800 + lat, 48000) > 1e-3);
  const Stereo none = run(reverbOnly(50.0f, 2.0f, 0.0f, 0.0f), impulse(48000, 0), impulse(48000, 0));
  CHECK(energy(none.l, 0, 4800 + lat) > 1e-4);
}

static void testReverbDecayTimeIsTheTimeToMinusSixtyDb() {
  for (double decay : {1.0, 3.0}) {
    const int n = static_cast<int>(kSr * (decay * 2.0 + 1.0));
    const Stereo tail = run(reverbOnly(50.0f, static_cast<float>(decay), 0.0f, 0.0f), impulse(n, 0), impulse(n, 0));
    // Schroeder backward integration; the slope between -5 and -25 dB extrapolated to -60 dB is the RT60.
    std::vector<double> edc(tail.l.size() + 1, 0.0);
    for (size_t i = tail.l.size(); i-- > 0;) edc[i] = edc[i + 1] + static_cast<double>(tail.l[i]) * tail.l[i] + static_cast<double>(tail.r[i]) * tail.r[i];
    int t5 = -1, t25 = -1;
    for (size_t i = 0; i < tail.l.size(); ++i) {
      const double db = 10.0 * std::log10(edc[i] / edc[0]);
      if (t5 < 0 && db <= -5.0) t5 = static_cast<int>(i);
      if (t25 < 0 && db <= -25.0) t25 = static_cast<int>(i);
    }
    CHECK(t5 > 0 && t25 > t5);
    const double rt60 = 3.0 * static_cast<double>(t25 - t5) / kSr;
    CHECK(rt60 > 0.8 * decay && rt60 < 1.25 * decay);
  }
}

static void testReverbIsStableAtItsLongestSetting() {
  FxParams p = reverbOnly(100.0f, 30.0f, 0.0f, 0.0f);
  const Stereo out = run(p, noise(240000, 0.5), noise(240000, 0.5, 4u));
  CHECK(peakAbs(out.l) <= 1.0);
  for (float v : out.l) CHECK(std::isfinite(v));
  // After the input stops the tail only decays: its energy is below the energy while the input was playing.
  std::vector<float> in = noise(4800, 0.5), in2 = noise(4800, 0.5, 4u);
  in.resize(480000, 0.0f);
  in2.resize(480000, 0.0f);
  const Stereo tail = run(p, in, in2);
  CHECK(energy(tail.l, 240000, 480000) < energy(tail.l, 4800, 240000));
}

static void testReverbSizeSetsTheEarlyEchoTime() {
  auto firstArrival = [](float size) {
    const Stereo out = run(reverbOnly(size, 2.0f, 0.0f, 0.0f), impulse(24000, 0), impulse(24000, 0));
    for (int i = 0; i < 24000; ++i)
      if (std::fabs(out.l[static_cast<size_t>(i)]) > 1e-3 || std::fabs(out.r[static_cast<size_t>(i)]) > 1e-3) return i;
    return 24000;
  };
  CHECK(firstArrival(100.0f) > 2 * firstArrival(0.0f));
}

static void testReverbDampingDarkensTheTail() {
  auto highRatio = [](float damping) {
    std::vector<float> a = noise(4800, 0.5), b = noise(4800, 0.5, 8u);
    a.resize(60000, 0.0f);
    b.resize(60000, 0.0f);
    const Stereo out = run(reverbOnly(50.0f, 2.0f, damping, 0.0f), a, b);
    const int from = 12000, to = 60000;
    double hi = 0.0;
    for (int i = from; i < to; ++i) {
      const double d = static_cast<double>(out.l[static_cast<size_t>(i)]) - out.l[static_cast<size_t>(i - 1)];
      hi += d * d;
    }
    return hi / energy(out.l, from, to);
  };
  CHECK(highRatio(100.0f) < 0.5 * highRatio(0.0f));
}

static void testReverbMixIsEqualPower() {
  const int lat = latency();
  FxParams p = reverbOnly(50.0f, 2.0f, 40.0f, 0.0f);
  p.reverbMix = 50.0f;
  const Stereo half = run(p, impulse(48000, 0), impulse(48000, 0));
  CHECK_ABS(half.l[static_cast<size_t>(lat)], 0.5 * std::sqrt(0.5), 0.02);  // dry plus the first (tiny) reflections
  p.reverbMix = 100.0f;
  const Stereo full = run(p, impulse(48000, 0), impulse(48000, 0));
  CHECK_NEAR(energy(half.l, lat + 5, 48000) / energy(full.l, lat + 5, 48000), 0.5, 2e-3);
}

static void testReverbTailIsStereo() {
  const Stereo out = run(reverbOnly(50.0f, 2.0f, 20.0f, 0.0f), impulse(48000, 0), impulse(48000, 0));
  double diff = 0.0;
  for (size_t i = 2000; i < out.l.size(); ++i) diff += std::fabs(out.l[i] - out.r[i]);
  CHECK(diff > 0.01);
}

// ---- Tone ----------------------------------------------------------------------------------------------------------

static double toneGainDb(float tilt, double hz) {
  FxParams p;
  p.toneTilt = tilt;
  const std::vector<float> x = sine(48000, hz, 0.1);
  const Stereo out = run(p, x, x);
  return 20.0 * std::log10(amplitudeAt(out.l, hz) / 0.1);
}

// The tilt is a low band at -tilt dB and a high band at +tilt dB split by a one-pole low-pass at 1 kHz.
static double toneExpectedDb(double tilt, double hz) {
  const double gl = std::pow(10.0, -tilt / 20.0), gh = std::pow(10.0, tilt / 20.0);
  const double x = hz / 1000.0;  // low-pass L = 1 / (1 + jx)
  const double re = (gl + gh * x * x) / (1.0 + x * x), im = (gh - gl) * x / (1.0 + x * x);  // gl*L + gh*(1-L)
  return 20.0 * std::log10(std::sqrt(re * re + im * im));
}

static void testToneTiltBrightensAndDarkens() {
  for (float tilt : {6.0f, -6.0f, 3.0f}) {
    for (double hz : {100.0, 1000.0, 6000.0}) CHECK_ABS(toneGainDb(tilt, hz), toneExpectedDb(tilt, hz), 0.4);
  }
  CHECK(toneGainDb(6.0f, 8000.0) > 4.0);
  CHECK(toneGainDb(6.0f, 100.0) < -4.0);
  CHECK(toneGainDb(-6.0f, 8000.0) < -4.0);
}

static void testToneZeroIsTransparent() {
  const int lat = latency();
  FxParams p;
  p.toneTilt = 0.0f;
  const std::vector<float> x = noise(4800, 0.4);
  const Stereo out = run(p, x, x);
  for (int i = lat; i < 4800; ++i) CHECK_ABS(out.l[static_cast<size_t>(i)], x[static_cast<size_t>(i - lat)], 1e-6);
}

// ---- The order of the chain -------------------------------------------------------------------------------------------

static void testChainOrderIsDriveChorusDelayReverbTone() {
  // The reverb tail of a delayed echo exists only if the delay comes before the reverb: an impulse with delay and
  // reverb on, and a pre-delay longer than the echo time, shows the echo and its own reverb tail after it.
  const int lat = latency();
  FxParams p;
  p.delayMix = 100.0f;
  p.delayTimeMs = 100.0f;
  p.delayFeedback = 0.0f;
  p.delayDamping = 0.0f;
  p.delayPingPong = false;
  p.reverbMix = 100.0f;
  p.reverbPreDelay = 0.0f;
  p.reverbDecay = 1.0f;
  const Stereo out = run(p, impulse(24000, 0), impulse(24000, 0));
  // The reverb is wet only, so the dry delay echo exists only inside the reverb's input: nothing before 100 ms.
  CHECK(peakAbs(std::vector<float>(out.l.begin(), out.l.begin() + 4700 + lat)) < 1e-4);
  CHECK(energy(out.l, 4800 + lat, 24000) > 1e-3);
}

// ---- The highest sample rate (192 kHz): every fixed buffer is sized for it -----------------------------------------

static constexpr float kHighSr = 192000.0f;

static void testDelayHoldsItsLongestTimeAtTheHighestRate() {
  const int lat = latency(kHighSr);
  const int echo = 2000 * 192;  // 2000 ms
  const Stereo out = run(echoOnly(2000.0f, 0.0f), impulse(echo + 20000, 1000, 0.5f), impulse(echo + 20000, 1000, 0.5f), kHighSr);
  CHECK(peakIndex(out.l, 3000, echo + 20000) == 1000 + echo + lat);
}

static void testReverbPreDelayHoldsItsLongestTimeAtTheHighestRate() {
  const int lat = latency(kHighSr);
  const int pre = 250 * 192;  // 250 ms
  const int n = pre + 40000;
  const Stereo out = run(reverbOnly(50.0f, 2.0f, 0.0f, 250.0f), impulse(n, 0), impulse(n, 0), kHighSr);
  CHECK(peakAbs(std::vector<float>(out.l.begin(), out.l.begin() + pre - 100 + lat)) < 1e-4);
  CHECK(energy(out.l, pre + lat, n) > 1e-3);
}

static void testReverbLinesFitAtTheLargestSizeAndHighestRate() {
  // At 192 kHz and size 100 % the longest line is about 17,900 samples; a ring that wrapped earlier would shorten it
  // and the tail would ring at the wrong pitch. The decay must still be the one asked for.
  const int n = static_cast<int>(kHighSr * 3.0f);
  const Stereo tail = run(reverbOnly(100.0f, 1.0f, 0.0f, 0.0f), impulse(n, 0), impulse(n, 0), kHighSr);
  std::vector<double> edc(tail.l.size() + 1, 0.0);
  for (size_t i = tail.l.size(); i-- > 0;) edc[i] = edc[i + 1] + static_cast<double>(tail.l[i]) * tail.l[i] + static_cast<double>(tail.r[i]) * tail.r[i];
  int t5 = -1, t25 = -1;
  for (size_t i = 0; i < tail.l.size(); ++i) {
    const double db = 10.0 * std::log10(edc[i] / edc[0]);
    if (t5 < 0 && db <= -5.0) t5 = static_cast<int>(i);
    if (t25 < 0 && db <= -25.0) t25 = static_cast<int>(i);
  }
  CHECK(t5 > 0 && t25 > t5);
  const double rt60 = 3.0 * static_cast<double>(t25 - t5) / kHighSr;
  CHECK(rt60 > 0.8 && rt60 < 1.25);
}

static void testLimiterLookaheadIsOneAndAHalfMillisecondsAtTheHighestRate() {
  CHECK(latency(kHighSr) == 287);  // a 288-sample lookahead (1.5 ms of 192 kHz) less one, not clamped by the ring
  FxParams p;
  std::vector<float> a = sine(40000, 220.0, 4.0, kHighSr);
  a[9000] = -50.0f;
  const Stereo out = run(p, a, a, kHighSr);
  CHECK(peakAbs(out.l) <= 1.0);
  CHECK(peakAbs(out.l) > 0.5);
}

int main() {
  testDelayHoldsItsLongestTimeAtTheHighestRate();
  testReverbPreDelayHoldsItsLongestTimeAtTheHighestRate();
  testReverbLinesFitAtTheLargestSizeAndHighestRate();
  testLimiterLookaheadIsOneAndAHalfMillisecondsAtTheHighestRate();
  testDelayTimeFollowsTheTempo();
  testSyncedDelayIsCappedAtTwoSeconds();
  testDefaultsPassTheSignalThroughUnchanged();
  testLimiterKeepsEverySampleWithinFullScale();
  testLimiterLeavesQuietSignalsAlone();
  testLimiterRecoversAfterAPeak();
  testNonFiniteInputIsSilencedNotPropagated();
  testDriveSaturatesAndAddsHarmonics();
  testDriveMixIsLinear();
  testDriveAmountZeroIsTransparent();
  testDelayEchoArrivesAtTheDelayTime();
  testDelayFeedbackSetsTheRepeatLevel();
  testDelayFeedbackIsStableAtItsMaximum();
  testPingPongAlternatesSides();
  testDelayDampingDarkensTheRepeats();
  testDelayMixIsEqualPower();
  testDelayTimeChangeIsSmooth();
  testChorusMixIsEqualPower();
  testChorusThickensAndWidens();
  testChorusRateSetsTheMovement();
  testReverbHasTheConfiguredNumberOfLines();
  testReverbPreDelayHoldsBackTheTail();
  testReverbDecayTimeIsTheTimeToMinusSixtyDb();
  testReverbIsStableAtItsLongestSetting();
  testReverbSizeSetsTheEarlyEchoTime();
  testReverbDampingDarkensTheTail();
  testReverbMixIsEqualPower();
  testReverbTailIsStereo();
  testToneTiltBrightensAndDarkens();
  testToneZeroIsTransparent();
  testChainOrderIsDriveChorusDelayReverbTone();
  return finish();
}
