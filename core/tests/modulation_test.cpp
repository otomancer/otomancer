// Native behaviour tests of the modulation system, through the C ABI only: the LFOs, the 6 modulation slots with
// every source and destination, and the hardwired routes.
//
// Expected values come from the documented scales (docs/patch-schema.md, "mod") and from equivalences: a slot fed by a
// constant source (the mod wheel) must sound exactly like the destination parameter moved by the slot's full scale.
// The LFO waveforms are read out of the stereo position: with Pan Spread 0 a voice sits in the centre, and a `pan`
// slot at +-100 % moves it by the modulator's value, so atan2(R, L) of any sample reads the modulator back.
#include <cmath>
#include <cstring>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kBlock = 128;
static constexpr int kInterval = 32;
static constexpr int kTableFramesForTest = 32;  // frames per wavetable (docs/patch-schema.md, Wavetables)
// The output limiter is always on: the voices run 12 dB down and the capture helpers undo that gain.
static constexpr float kTestLevelDb = -12.0f;
static constexpr double kPi = 3.14159265358979323846;
// The limiter delays the output by its lookahead (1.5 ms), and a control-rate value takes about half an interval to arrive.
static constexpr int kLatency = 72 + 16;

struct Stereo {
  std::vector<float> l, r;
};

static Stereo capture(double seconds) {
  static float l[kBlock], r[kBlock];
  Stereo out;
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    out.l.insert(out.l.end(), l, l + kBlock);
    out.r.insert(out.r.end(), r, r + kBlock);
  }
  return out;
}

static void loadBlob(const PatchBlob& blob) {
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch(0) == 0);
}

// A steady sine voice, centred, filter wide open, no drift: what the modulation is applied to.
static PatchBlob baseBlob() {
  PatchBlob b;
  setDefaults(b);
  EngineParams& e = b.engine;
  e.ampEnv_attack = 0.5f;
  e.ampEnv_sustain = 100.0f;
  e.ampEnv_velocity = 0.0f;
  e.voice_level = kTestLevelDb;
  e.voice_drift = 0.0f;
  e.voice_panSpread = 0.0f;
  e.oscA_level = 100.0f;
  e.oscA_table = 0;
  e.oscA_position = 0.0f;
  e.filter_cutoff = 20000.0f;
  e.filter_resonance = 0.0f;
  e.filter_keytrack = 0.0f;
  return b;
}

static void start(const PatchBlob& b) {
  llm_init(kSr);
  llm_all_notes_off();
  loadBlob(b);
}

static_assert(offsetof(EngineParams, mod1_source) - offsetof(EngineParams, mod0_source) == 3 * sizeof(int32_t), "slots are contiguous");

static void setSlot(PatchBlob& b, int slot, ModSource src, ModDestination dst, float amount) {
  int32_t* p = &b.engine.mod0_source + 3 * slot;
  p[0] = static_cast<int32_t>(src);
  p[1] = static_cast<int32_t>(dst);
  const float a = amount;
  std::memcpy(p + 2, &a, sizeof(float));
}

// The stereo position read from the signal: -1 (left) .. +1 (right), NaN where the sample is too small to tell.
static double panAt(const Stereo& s, size_t i) {
  const double l = std::fabs(s.l[i]), r = std::fabs(s.r[i]);
  if (l + r < 0.05) return NAN;
  return std::atan2(r, l) * 4.0 / kPi - 1.0;
}

// Largest deviation of the read-out position from `expected(t)` (t in seconds, latency removed) over [from, to).
// Samples within `slack` seconds of a jump of the expected curve (the edge of a saw or a square, where the value is in
// transit over one control interval) are not compared.
template <typename F>
static double worstPanError(const Stereo& s, double from, double to, F expected, double slack = 0.0) {
  double worst = 0.0;
  for (size_t i = static_cast<size_t>(from * kSr); i < static_cast<size_t>(to * kSr) && i < s.l.size(); ++i) {
    const double p = panAt(s, i);
    if (std::isnan(p)) continue;
    const double t = (static_cast<double>(i) - kLatency) / kSr;
    double lo = expected(t), hi = lo;
    for (int k = -4; k <= 4 && slack > 0.0; ++k) {
      lo = std::fmin(lo, expected(t + slack * k / 4.0));
      hi = std::fmax(hi, expected(t + slack * k / 4.0));
    }
    if (hi - lo > 0.3) continue;  // at an edge, where the value is in transit
    worst = std::fmax(worst, std::fabs(p - expected(t)));
  }
  return worst;
}

// The position read-out of the whole capture, one value per sample (NaN where it cannot be told).
static std::vector<double> panSeries(const Stereo& s) {
  std::vector<double> out(s.l.size());
  for (size_t i = 0; i < out.size(); ++i) out[i] = panAt(s, i);
  return out;
}

static double mean(const std::vector<double>& x, double from, double to) {
  double sum = 0.0;
  int n = 0;
  for (size_t i = static_cast<size_t>(from * kSr); i < static_cast<size_t>(to * kSr) && i < x.size(); ++i)
    if (!std::isnan(x[i])) {
      sum += x[i];
      ++n;
    }
  return n ? sum / n : NAN;
}

// Times (seconds, latency removed) at which the read-out position crosses zero, upwards or downwards.
static std::vector<double> crossings(const std::vector<double>& pan, bool upwards) {
  std::vector<double> out;
  double prev = NAN;
  for (size_t i = 0; i < pan.size(); ++i) {
    if (std::isnan(pan[i])) continue;
    if (!std::isnan(prev) && ((upwards && prev < 0.0 && pan[i] >= 0.0) || (!upwards && prev >= 0.0 && pan[i] < 0.0)))
      out.push_back((static_cast<double>(i) - kLatency) / kSr);
    prev = pan[i];
  }
  return out;
}


static double sineShape(double phase) { return std::sin(2.0 * kPi * phase); }
static double triangleShape(double phase) { return phase < 0.25 ? 4.0 * phase : (phase < 0.75 ? 2.0 - 4.0 * phase : 4.0 * phase - 4.0); }
static double sawShape(double phase) { return 2.0 * phase - 1.0; }
static double squareShape(double phase) { return phase < 0.5 ? 1.0 : -1.0; }
static double cyclePhase(double t, double hz) { return t * hz - std::floor(t * hz); }

static PatchBlob lfo2ToPan(LfoShape shape, float rateHz) {
  PatchBlob b = baseBlob();
  b.engine.lfo2_shape = static_cast<int32_t>(shape);
  b.engine.lfo2_rate = rateHz;
  setSlot(b, 0, ModSource::lfo2, ModDestination::pan, 100.0f);
  return b;
}

// ---- LFO shapes ------------------------------------------------------------------------------------------------------

static void testLfo2SineMovesThePan() {
  start(lfo2ToPan(LfoShape::sine, 2.0f));
  llm_note_on(60, 100);
  const Stereo s = capture(1.5);
  CHECK(worstPanError(s, 0.05, 1.5, [](double t) { return sineShape(cyclePhase(t, 2.0)); }) < 0.06);
}

static void testTriangleSawAndSquareFollowTheirDefinitions() {
  struct Case {
    LfoShape shape;
    double (*f)(double);
  } cases[] = {{LfoShape::triangle, triangleShape}, {LfoShape::saw, sawShape}, {LfoShape::square, squareShape}};
  for (const Case& c : cases) {
    start(lfo2ToPan(c.shape, 2.0f));
    llm_note_on(60, 100);
    const Stereo s = capture(1.5);
    const double slack = c.shape == LfoShape::triangle ? 0.0 : 0.003;
    CHECK(worstPanError(s, 0.05, 1.5, [&](double t) { return c.f(cyclePhase(t, 2.0)); }, slack) < 0.06);
  }
}

static void testSampleAndHoldHoldsOneRandomValuePerCycle() {
  start(lfo2ToPan(LfoShape::sample_hold, 4.0f));
  llm_note_on(60, 100);
  const std::vector<double> pan = panSeries(capture(3.0));
  std::vector<double> held;
  for (int cycle = 1; cycle < 11; ++cycle) {
    const double t0 = cycle * 0.25 + 0.02, t1 = (cycle + 1) * 0.25 - 0.02;  // away from the cycle edges
    const double mid = mean(pan, t0 + (t1 - t0) / 2 - 0.01, t0 + (t1 - t0) / 2 + 0.01);
    held.push_back(mid);
    for (size_t i = static_cast<size_t>(t0 * kSr); i < static_cast<size_t>(t1 * kSr); ++i)
      if (!std::isnan(pan[i])) CHECK(std::fabs(pan[i] - mid) < 0.03);
    CHECK(mid >= -1.0 && mid <= 1.0);
  }
  int changes = 0;
  double lo = 2.0, hi = -2.0;
  for (size_t i = 1; i < held.size(); ++i) changes += std::fabs(held[i] - held[i - 1]) > 0.05;
  for (double h : held) {
    lo = std::fmin(lo, h);
    hi = std::fmax(hi, h);
  }
  CHECK(changes >= 7);
  CHECK(hi - lo > 0.8);  // random values over the whole bipolar range
}

static void testSmoothRandomMovesWithoutJumps() {
  start(lfo2ToPan(LfoShape::smooth_random, 4.0f));
  llm_note_on(60, 100);
  const std::vector<double> pan = panSeries(capture(3.0));
  double lo = 2.0, hi = -2.0, maxStep = 0.0;
  for (size_t i = static_cast<size_t>(0.05 * kSr) + 1; i < pan.size(); ++i) {
    if (std::isnan(pan[i]) || std::isnan(pan[i - 1])) continue;
    lo = std::fmin(lo, pan[i]);
    hi = std::fmax(hi, pan[i]);
    maxStep = std::fmax(maxStep, std::fabs(pan[i] - pan[i - 1]));
  }
  CHECK(hi - lo > 0.6);
  CHECK(lo >= -1.0 && hi <= 1.0);
  CHECK(maxStep < 0.01);  // random values joined by a smooth curve, not stepped
}

// ---- LFO rate, sync and division -------------------------------------------------------------------------------------

static void testFreeRateIsInHertz() {
  for (float hz : {0.5f, 5.0f, 20.0f}) {
    start(lfo2ToPan(LfoShape::square, hz));
    llm_note_on(60, 100);
    const std::vector<double> pan = panSeries(capture(2.0));
    const double edges = static_cast<double>(crossings(pan, true).size() + crossings(pan, false).size());
    CHECK_ABS(edges, 2.0 * hz * 2.0, 1.5);
  }
}

// Period of a square LFO read from two consecutive falling edges, in seconds.
static double measuredPeriod(const std::vector<double>& pan) {
  const std::vector<double> falling = crossings(pan, false);
  return falling.size() >= 2 ? falling[1] - falling[0] : NAN;
}

static const float kDivisionBeatsExpected[15] = {0.125f, 1.0f / 6, 0.25f, 0.375f, 1.0f / 3, 0.5f, 0.75f, 2.0f / 3, 1.0f, 1.5f, 2.0f, 4.0f, 8.0f, 16.0f, 32.0f};

static void testSyncedLfosFollowTheTempoAndEveryDivision() {
  for (float tempo : {240.0f, 90.0f}) {
    for (int d = 0; d < 15; ++d) {
      const double period = kDivisionBeatsExpected[d] * 60.0 / tempo;
      if (period > 12.0) continue;  // a 21 s cycle would only make the test slow
      for (int which = 0; which < 2; ++which) {
        PatchBlob b = baseBlob();
        b.tempo = tempo;
        b.engine.lfo2_rate = 0.01f;  // a free rate that the sync must override
        if (which == 0) {
          b.engine.lfo2_shape = static_cast<int32_t>(LfoShape::square);
          b.engine.lfo2_sync = 1;
          b.engine.lfo2_division = d;
          setSlot(b, 0, ModSource::lfo2, ModDestination::pan, 100.0f);
        } else {
          b.engine.lfo1_shape = static_cast<int32_t>(LfoShape::square);
          b.engine.lfo1_rate = 0.01f;
          b.engine.lfo1_sync = 1;
          b.engine.lfo1_division = d;
          setSlot(b, 0, ModSource::lfo1, ModDestination::pan, 100.0f);
        }
        start(b);
        llm_note_on(60, 100);
        const double measured = measuredPeriod(panSeries(capture(period * 2.0 + 0.05)));
        CHECK_ABS(measured, period, 0.0008 + 0.003 * period);
      }
    }
  }
}

// ---- LFO1: retrigger and fade-in -------------------------------------------------------------------------------------

static PatchBlob lfo1SawToPan(bool retrigger) {
  PatchBlob b = baseBlob();
  b.engine.lfo1_shape = static_cast<int32_t>(LfoShape::saw);
  b.engine.lfo1_rate = 1.0f;
  b.engine.lfo1_retrigger = retrigger ? 1 : 0;
  b.engine.ampEnv_release = 5.0f;
  setSlot(b, 0, ModSource::lfo1, ModDestination::pan, 100.0f);
  return b;
}

// Position at the start of a second note, played at 0.512 s after the first.
static double positionAtStartOfSecondNote(bool retrigger) {
  start(lfo1SawToPan(retrigger));
  llm_note_on(60, 100);
  capture(0.2);
  llm_note_off(60);
  capture(0.512 - 0.2);
  llm_note_on(64, 100);
  const std::vector<double> pan = panSeries(capture(0.1));
  return mean(pan, 0.004, 0.012);
}

static void testLfo1RetriggerRestartsTheCycleOnEachNote() {
  CHECK_ABS(positionAtStartOfSecondNote(true), -1.0, 0.06);  // a saw begins at -1
}

static void testLfo1WithoutRetriggerRunsFreeAcrossNotes() {
  // After 0.512 s of a 1 Hz cycle the saw is at 2 x 0.512 - 1.
  CHECK_ABS(positionAtStartOfSecondNote(false), 2.0 * 0.512 - 1.0, 0.06);
}

static void testLfo1FadeInRampsTheDepth() {
  PatchBlob b = baseBlob();
  b.engine.lfo1_shape = static_cast<int32_t>(LfoShape::square);
  b.engine.lfo1_rate = 0.5f;  // the first half cycle lasts 1 s
  b.engine.lfo1_fadeIn = 800.0f;
  setSlot(b, 0, ModSource::lfo1, ModDestination::pan, 100.0f);
  start(b);
  llm_note_on(60, 100);
  const std::vector<double> pan = panSeries(capture(1.0));
  for (double t : {0.2, 0.4, 0.6}) CHECK_ABS(mean(pan, t - 0.01, t + 0.01), t / 0.8, 0.05);
  CHECK_ABS(mean(pan, 0.9, 0.95), 1.0, 0.03);

  b.engine.lfo1_fadeIn = 0.0f;
  start(b);
  llm_note_on(60, 100);
  CHECK_ABS(mean(panSeries(capture(0.2)), 0.05, 0.1), 1.0, 0.03);
}

static void testMonoTakeoverLeavesAFreeLfo1Alone() {
  PatchBlob b = baseBlob();
  b.engine.voice_mode = static_cast<int32_t>(VoiceMode::mono);
  b.engine.lfo1_shape = static_cast<int32_t>(LfoShape::square);
  b.engine.lfo1_rate = 0.5f;  // positive for the first second
  b.engine.lfo1_retrigger = 0;
  b.engine.lfo1_fadeIn = 200.0f;
  setSlot(b, 0, ModSource::lfo1, ModDestination::pan, 100.0f);
  start(b);
  llm_note_on(60, 100);
  capture(0.5);
  llm_note_on(64, 100);  // the same voice takes the new note: no restart of the fade-in
  CHECK_ABS(mean(panSeries(capture(0.1)), 0.01, 0.05), 1.0, 0.03);
  b.engine.lfo1_retrigger = 1;  // with retrigger the new note restarts the cycle and its fade-in
  start(b);
  llm_note_on(60, 100);
  capture(0.5);
  llm_note_on(64, 100);
  CHECK(mean(panSeries(capture(0.1)), 0.003, 0.01) < 0.2);
}

// ---- Mod wheel and the lfo1-rate destination -------------------------------------------------------------------------

static void testModWheelIsAUnipolarSourceThatIsClampedAndIgnoresNaN() {
  PatchBlob b = baseBlob();
  setSlot(b, 0, ModSource::mod_wheel, ModDestination::pan, 100.0f);
  start(b);
  llm_note_on(60, 100);
  auto settled = [&](float wheel) {
    llm_mod_wheel(wheel);
    capture(0.05);
    return mean(panSeries(capture(0.05)), 0.01, 0.04);
  };
  CHECK_ABS(settled(0.25f), 0.25, 0.02);
  CHECK_ABS(settled(NAN), 0.25, 0.02);
  CHECK_ABS(settled(5.0f), 1.0, 0.02);
  CHECK_ABS(settled(-3.0f), 0.0, 0.02);
}

static int edgeCountPerSecond(float wheel, float amount) {
  PatchBlob b = baseBlob();
  b.engine.lfo1_shape = static_cast<int32_t>(LfoShape::square);
  b.engine.lfo1_rate = 2.0f;
  setSlot(b, 0, ModSource::lfo1, ModDestination::pan, 100.0f);
  setSlot(b, 1, ModSource::mod_wheel, ModDestination::lfo1_rate, amount);
  start(b);
  llm_mod_wheel(wheel);
  llm_note_on(60, 100);
  const std::vector<double> pan = panSeries(capture(1.0));
  return static_cast<int>(crossings(pan, true).size() + crossings(pan, false).size());
}

static void testLfo1RateDestinationScalesTheRateByFourOctavesAtFullAmount() {
  CHECK_ABS(edgeCountPerSecond(0.0f, 100.0f), 4.0, 1.0);    // 2 Hz: 4 edges a second
  CHECK_ABS(edgeCountPerSecond(1.0f, 50.0f), 16.0, 1.5);    // +2 oct: x4 = 8 Hz
  CHECK_ABS(edgeCountPerSecond(1.0f, 100.0f), 64.0, 3.0);   // +4 oct: x16 = 32 Hz
  CHECK_ABS(edgeCountPerSecond(1.0f, -50.0f), 1.0, 1.1);    // -2 oct: /4 = 0.5 Hz
}

// ---- Every source, read out through the stereo position --------------------------------------------------------------

static PatchBlob sourceToPan(ModSource src) {
  PatchBlob b = baseBlob();
  setSlot(b, 0, src, ModDestination::pan, 100.0f);
  return b;
}

static void testVelocityIsUnipolar() {
  start(sourceToPan(ModSource::velocity));
  llm_note_on(60, 64);
  CHECK_ABS(mean(panSeries(capture(0.1)), 0.03, 0.09), 64.0 / 127.0, 0.02);
  llm_all_notes_off();
  capture(0.5);
  llm_note_on(60, 127);
  CHECK_ABS(mean(panSeries(capture(0.1)), 0.03, 0.09), 1.0, 0.02);
}

static void testEnvelopeSourcesFollowTheirEnvelopes() {
  PatchBlob b = sourceToPan(ModSource::amp_env);
  b.engine.ampEnv_attack = 400.0f;
  b.engine.ampEnv_decay = 100.0f;
  b.engine.ampEnv_sustain = 50.0f;
  start(b);
  llm_note_on(60, 100);
  const std::vector<double> early = panSeries(capture(0.05));
  CHECK(mean(early, 0.03, 0.05) < 0.25);  // still rising
  capture(1.5);
  CHECK_ABS(mean(panSeries(capture(0.1)), 0.02, 0.09), 0.5, 0.03);  // at the sustain level

  b = sourceToPan(ModSource::mod_env);
  b.engine.modEnv_attack = 5.0f;
  b.engine.modEnv_decay = 100.0f;
  b.engine.modEnv_sustain = 30.0f;
  start(b);
  llm_note_on(60, 100);
  capture(1.0);
  CHECK_ABS(mean(panSeries(capture(0.1)), 0.02, 0.09), 0.3, 0.03);
}

static void testNoteSourceIsBipolarAroundMiddleCAndFiveOctavesIsFullScale() {
  struct Case {
    int note;
    double expected;
  } cases[] = {{60, 0.0}, {72, 0.2}, {48, -0.2}, {84, 0.4}, {36, -0.4}, {120, 1.0}, {0, -1.0}};
  for (const Case& c : cases) {
    start(sourceToPan(ModSource::note));
    llm_note_on(c.note, 100);
    CHECK_ABS(mean(panSeries(capture(0.15)), 0.05, 0.14), c.expected, 0.03);
  }
}

static void testNoteRandomIsFixedPerNoteAndDiffersBetweenNotes() {
  PatchBlob b = sourceToPan(ModSource::note_random);
  b.engine.ampEnv_release = 5.0f;
  start(b);
  double lo = 2.0, hi = -2.0;
  for (int i = 0; i < 12; ++i) {
    llm_note_on(60, 100);
    const std::vector<double> pan = panSeries(capture(0.3));
    const double first = mean(pan, 0.02, 0.05), last = mean(pan, 0.25, 0.28);
    CHECK_ABS(first, last, 0.02);  // fixed for the note
    CHECK(first >= -0.02 && first <= 1.02);
    lo = std::fmin(lo, first);
    hi = std::fmax(hi, first);
    llm_note_off(60);
    capture(0.05);
  }
  CHECK(hi - lo > 0.4);  // the same key gives a new value every time
}

static void testDriftIsABipolarSlowWanderIndependentOfVoiceDrift() {
  start(sourceToPan(ModSource::drift));  // voice.drift is 0 here: the source does not depend on it
  llm_note_on(60, 100);
  const std::vector<double> pan = panSeries(capture(14.0));
  double lo = 2.0, hi = -2.0, maxStep = 0.0;
  for (size_t i = 1; i < pan.size(); ++i) {
    if (std::isnan(pan[i]) || std::isnan(pan[i - 1])) continue;
    lo = std::fmin(lo, pan[i]);
    hi = std::fmax(hi, pan[i]);
    maxStep = std::fmax(maxStep, std::fabs(pan[i] - pan[i - 1]));
  }
  CHECK(hi - lo > 0.15);
  CHECK(lo >= -1.0 && hi <= 1.0);
  CHECK(lo < 0.0 && hi > 0.0);  // bipolar
  CHECK(maxStep < 0.002);       // slow and smooth
}

// ---- Slots add up; unused slots do nothing ---------------------------------------------------------------------------

static double settledPan(const PatchBlob& b, float wheel = 1.0f) {
  start(b);
  llm_mod_wheel(wheel);
  llm_note_on(60, 100);
  capture(0.05);
  return mean(panSeries(capture(0.1)), 0.02, 0.09);
}

static void testSlotsSumOnOneDestination() {
  PatchBlob b = baseBlob();
  setSlot(b, 0, ModSource::mod_wheel, ModDestination::pan, 50.0f);
  setSlot(b, 1, ModSource::mod_wheel, ModDestination::pan, 30.0f);
  CHECK_ABS(settledPan(b), 0.8, 0.02);
  setSlot(b, 1, ModSource::mod_wheel, ModDestination::pan, -50.0f);
  CHECK_ABS(settledPan(b), 0.0, 0.02);
  setSlot(b, 1, ModSource::none, ModDestination::pan, 100.0f);  // no source: nothing to add
  CHECK_ABS(settledPan(b), 0.5, 0.02);
  setSlot(b, 1, ModSource::mod_wheel, ModDestination::none, 100.0f);  // no destination
  CHECK_ABS(settledPan(b), 0.5, 0.02);
  setSlot(b, 5, ModSource::mod_wheel, ModDestination::pan, 20.0f);  // the last slot works like the others
  CHECK_ABS(settledPan(b), 0.7, 0.02);
}

// ---- Every destination at its documented full scale ------------------------------------------------------------------
// A slot fed by the mod wheel at 1 holds its destination at the full scale times the amount; the result must be the same
// as setting the destination's own parameter to that value.

static std::vector<float> renderNote(const PatchBlob& b, int note = 60, float wheel = 1.0f, double seconds = 0.4) {
  start(b);
  llm_mod_wheel(wheel);
  llm_note_on(note, 100);
  return capture(seconds).l;
}

static double energyOf(const std::vector<float>& x) {
  double e = 0.0;
  for (float v : x) e += static_cast<double>(v) * v;
  return e;
}

static double residualDb(const std::vector<float>& a, const std::vector<float>& b) {
  double diff = 0.0;
  for (size_t i = 0; i < a.size() && i < b.size(); ++i) diff += (static_cast<double>(a[i]) - b[i]) * (static_cast<double>(a[i]) - b[i]);
  return 10.0 * std::log10((diff + 1e-30) / (energyOf(a) + 1e-30));
}

// `routed` has the slot, `direct` has the parameter moved, `untouched` has neither: the slot must change the sound and
// land on the direct render.
static void checkSlotEqualsParameter(const char* name, const PatchBlob& untouched, const PatchBlob& routed, const PatchBlob& direct) {
  const std::vector<float> a = renderNote(routed), d = renderNote(direct), u = renderNote(untouched);
  const double match = residualDb(d, a), moved = residualDb(d, u);
  if (!(match < -70.0) || !(moved > -20.0)) std::fprintf(stderr, "destination %s: residual to the direct render %.1f dB, to the untouched %.1f dB\n", name, match, moved);
  CHECK(match < -70.0);
  CHECK(moved > -20.0);  // the test would pass vacuously if the parameter had no audible effect
}

static void testPitchDestinationsSpanPlusMinusTwentyFourSemitones() {
  PatchBlob u = baseBlob();
  u.engine.oscB_level = 100.0f;
  u.engine.oscB_table = 0;
  u.engine.oscB_position = 0.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_pitch, 50.0f);  // +12 st
  d.engine.oscA_octave = 1;
  checkSlotEqualsParameter("osc-a-pitch +50%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_pitch, -25.0f);  // -6 st
  d.engine.oscA_semitone = -6;
  checkSlotEqualsParameter("osc-a-pitch -25%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_b_pitch, 100.0f);  // +24 st
  d.engine.oscB_octave = 2;
  checkSlotEqualsParameter("osc-b-pitch +100%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_b_pitch, -50.0f);  // -12 st
  d.engine.oscB_octave = -1;
  checkSlotEqualsParameter("osc-b-pitch -50%", u, r, d);
}

static void testPositionDestinationsSpanTheWholeTable() {
  PatchBlob u = baseBlob();
  u.engine.oscA_table = static_cast<int32_t>(Wavetable::saw_sync);
  u.engine.oscA_position = 20.0f;
  u.engine.oscB_table = static_cast<int32_t>(Wavetable::harmonics);
  u.engine.oscB_position = 70.0f;
  u.engine.oscB_level = 80.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_position, 30.0f);
  d.engine.oscA_position = 50.0f;
  checkSlotEqualsParameter("osc-a-position +30%", u, r, d);
  u.engine.oscA_level = 0.0f;  // Osc B alone, so that its position is what is heard
  u.engine.oscB_table = static_cast<int32_t>(Wavetable::saw_sync);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_b_position, -45.0f);
  d.engine.oscB_position = 25.0f;
  checkSlotEqualsParameter("osc-b-position -45%", u, r, d);
  u.engine.oscA_level = 100.0f;
  u.engine.oscB_level = 0.0f;
  r = u;
  d = u;  // clamped at the ends of the table
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_position, 100.0f);
  d.engine.oscA_position = 100.0f;
  checkSlotEqualsParameter("osc-a-position clamp", u, r, d);
}

static void testLevelDestinationsAreInPercentagePointsAndClamp() {
  PatchBlob u = baseBlob();
  u.engine.oscA_level = 40.0f;
  u.engine.oscB_level = 20.0f;
  u.engine.oscB_table = static_cast<int32_t>(Wavetable::saw_sync);
  u.engine.oscB_octave = 1;
  u.engine.noise_level = 10.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_level, 30.0f);
  d.engine.oscA_level = 70.0f;
  checkSlotEqualsParameter("osc-a-level +30%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_b_level, 40.0f);
  d.engine.oscB_level = 60.0f;
  checkSlotEqualsParameter("osc-b-level +40%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::noise_level, 50.0f);
  d.engine.noise_level = 60.0f;
  checkSlotEqualsParameter("noise-level +50%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::osc_a_level, -60.0f);  // below zero stops at silence
  d.engine.oscA_level = 0.0f;
  const std::vector<float> a = renderNote(r), z = renderNote(d);
  CHECK(residualDb(z, a) < -70.0 || energyOf(a) < 1e-12);
}

static void testFmDestinationIsInPointsOfTheFmRange() {
  PatchBlob u = baseBlob();
  u.engine.oscB_table = static_cast<int32_t>(Wavetable::saw_sync);
  u.engine.oscB_level = 0.0f;
  u.engine.oscA_fm = 20.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::fm, 30.0f);
  d.engine.oscA_fm = 50.0f;
  checkSlotEqualsParameter("fm +30%", u, r, d);
}

static void testFilterDestinations() {
  PatchBlob u = baseBlob();
  u.engine.oscA_table = static_cast<int32_t>(Wavetable::saw_sync);
  u.engine.oscA_position = 0.0f;
  u.engine.filter_cutoff = 500.0f;
  u.engine.filter_resonance = 20.0f;
  u.engine.filter_morph = 10.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::filter_cutoff, 50.0f);  // +4 octaves
  d.engine.filter_cutoff = 8000.0f;
  checkSlotEqualsParameter("filter-cutoff +50%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::filter_cutoff, -25.0f);  // -2 octaves
  d.engine.filter_cutoff = 125.0f;
  checkSlotEqualsParameter("filter-cutoff -25%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::filter_resonance, 40.0f);
  d.engine.filter_resonance = 60.0f;
  checkSlotEqualsParameter("filter-resonance +40%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::filter_morph, 45.0f);
  d.engine.filter_morph = 55.0f;
  checkSlotEqualsParameter("filter-morph +45%", u, r, d);
}

static void testPanDestinationMovesFullLeftToFullRight() {
  auto position = [&](float amount) {
    PatchBlob b = baseBlob();
    setSlot(b, 0, ModSource::mod_wheel, ModDestination::pan, amount);
    return settledPan(b);
  };
  CHECK_ABS(position(100.0f), 1.0, 0.02);
  CHECK_ABS(position(-100.0f), -1.0, 0.02);
  CHECK_ABS(position(50.0f), 0.5, 0.02);
  CHECK_ABS(position(0.0f), 0.0, 0.02);
  // Equal power: the centre keeps unity gain, hard pan puts all of it on one side.
  PatchBlob b = baseBlob();
  setSlot(b, 0, ModSource::mod_wheel, ModDestination::pan, 100.0f);
  start(b);
  llm_mod_wheel(1.0f);
  llm_note_on(60, 100);
  capture(0.05);
  const Stereo s = capture(0.1);
  CHECK(energyOf(s.l) < 1e-6 * energyOf(s.r));
}

static void testAmpDestinationIsAGainAroundUnity() {
  PatchBlob u = baseBlob();
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::amp, -50.0f);  // half the gain
  d.engine.voice_level = kTestLevelDb - 6.0205999f;
  checkSlotEqualsParameter("amp -50%", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::amp, 100.0f);  // double
  d.engine.voice_level = kTestLevelDb + 6.0205999f;
  checkSlotEqualsParameter("amp +100%", u, r, d);
  setSlot(r, 0, ModSource::mod_wheel, ModDestination::amp, -100.0f);  // silence
  CHECK(energyOf(renderNote(r)) < 1e-12);
}

// ---- The hardwired routes are the same routes as slots ---------------------------------------------------------------

static void testHardwiredRoutesMatchTheirSlotEquivalents() {
  PatchBlob u = baseBlob();
  u.engine.oscA_table = static_cast<int32_t>(Wavetable::saw_sync);
  u.engine.oscA_position = 0.0f;
  u.engine.filter_cutoff = 400.0f;
  u.engine.modEnv_attack = 50.0f;
  u.engine.modEnv_decay = 300.0f;
  u.engine.modEnv_sustain = 20.0f;
  PatchBlob r = u, d = u;
  setSlot(r, 0, ModSource::mod_env, ModDestination::filter_cutoff, 25.0f);  // 25 % of 8 octaves
  d.engine.filter_envAmount = 2.0f;
  checkSlotEqualsParameter("Mod Env -> cutoff", u, r, d);
  r = u;
  d = u;
  setSlot(r, 0, ModSource::velocity, ModDestination::filter_cutoff, 12.5f);  // 1 octave at full velocity
  d.engine.filter_velocity = 1.0f;
  checkSlotEqualsParameter("velocity -> cutoff", u, r, d);
  // Keytrack 100 %: one octave of cutoff per octave of pitch from C4. The note source: 60 semitones = 8 octaves.
  r = u;
  d = u;
  setSlot(r, 0, ModSource::note, ModDestination::filter_cutoff, 62.5f);
  d.engine.filter_keytrack = 100.0f;
  const std::vector<float> a = renderNote(r, 84), c = renderNote(d, 84), n = renderNote(u, 84);
  CHECK(residualDb(c, a) < -70.0);
  CHECK(residualDb(c, n) > -20.0);
  // Hardwired and slot routes add.
  r = u;
  d = u;
  r.engine.filter_envAmount = 1.0f;
  setSlot(r, 0, ModSource::mod_env, ModDestination::filter_cutoff, 12.5f);
  d.engine.filter_envAmount = 2.0f;
  checkSlotEqualsParameter("Mod Env route plus slot", u, r, d);
}

static void testVelocityToAmpIsHardwired() {
  PatchBlob b = baseBlob();
  b.engine.ampEnv_velocity = 100.0f;
  start(b);
  llm_note_on(60, 64);
  const double quiet = energyOf(capture(0.2).l);
  start(b);
  llm_note_on(60, 127);
  const double loud = energyOf(capture(0.2).l);
  CHECK_ABS(10.0 * std::log10(quiet / loud), 20.0 * std::log10(64.0 / 127.0), 0.3);
}

// ---- A moving LFO and a parameter sweep end to end -------------------------------------------------------------------

static double rmsOver(const std::vector<float>& x, double from, double to) {
  double e = 0.0;
  size_t n = 0;
  for (size_t i = static_cast<size_t>(from * kSr); i < static_cast<size_t>(to * kSr) && i < x.size(); ++i, ++n) e += static_cast<double>(x[i]) * x[i];
  return std::sqrt(e / static_cast<double>(n ? n : 1));
}

static void testLfo2SweepsTheFilterCutoff() {
  // A 988 Hz sine through the 12 dB low-pass at 1 kHz, the cutoff swinging +-2 octaves with a sine LFO at 1 Hz.
  // The level follows the analytic response of the filter at the instantaneous cutoff.
  PatchBlob b = baseBlob();
  b.engine.filter_cutoff = 1000.0f;
  b.engine.lfo2_shape = static_cast<int32_t>(LfoShape::sine);
  b.engine.lfo2_rate = 1.0f;
  setSlot(b, 0, ModSource::lfo2, ModDestination::filter_cutoff, 25.0f);
  start(b);
  llm_note_on(83, 100);
  const std::vector<float> out = capture(2.2).l;
  const double hz = 440.0 * std::pow(2.0, (83 - 69) / 12.0);
  auto gainDb = [&](double cutoff) {  // resonance 0: Q = 0.5, so the response is 1 / (1 + s^2) with s = tan(pi f / sr) / tan(pi fc / sr)
    const double s = std::tan(kPi * hz / kSr) / std::tan(kPi * cutoff / kSr);
    return 20.0 * std::log10(1.0 / (1.0 + s * s));
  };
  const double lat = kLatency / kSr;
  const double reference = rmsOver(out, 1.0 + lat - 0.01, 1.0 + lat + 0.01);  // the LFO crosses 0 at 1 s: a cutoff of 1 kHz
  CHECK_ABS(20.0 * std::log10(reference), gainDb(1000.0) + 20.0 * std::log10(0.25118864 / std::sqrt(2.0)), 1.0);
  for (double t : {0.15, 0.25, 0.35, 0.65, 0.75, 0.85, 1.15, 1.25, 1.35, 1.65, 1.75, 1.85}) {
    const double lfo = std::sin(2.0 * kPi * t);
    const double expectedDb = gainDb(1000.0 * std::pow(2.0, 2.0 * lfo)) - gainDb(1000.0);
    const double measuredDb = 20.0 * std::log10(rmsOver(out, t + lat - 0.01, t + lat + 0.01) / reference);
    CHECK_ABS(measuredDb, expectedDb, 1.5);
  }
}

// ---- No zipper noise on a sweep --------------------------------------------------------------------------------------
// Zipper noise is a staircase in a parameter: each step is a small click, and a train of them is a buzz. A sine through
// a smooth gain change has almost no content in its fourth difference (the tone's own is tiny at 440 Hz), while a click
// shows up in it at the size of the step. The sweep is driven from the host a block at a time, as the web worklet does;
// the staircase the engine would produce without smoothing is built from two static renders and measured the same way.

static double maxFourthDifference(const std::vector<float>& x, size_t from, size_t to) {
  double worst = 0.0;
  for (size_t i = from + 4; i < to && i < x.size(); ++i) {
    const double d = static_cast<double>(x[i]) - 4.0 * x[i - 1] + 6.0 * x[i - 2] - 4.0 * x[i - 3] + x[i - 4];
    worst = std::fmax(worst, std::fabs(d));
  }
  return worst;
}

// Renders `blocks` blocks of one held note, setting `param` to value(block) before each block.
template <typename F>
static std::vector<float> renderSweep(const PatchBlob& b, ParamId param, int blocks, F value) {
  start(b);
  llm_note_on(69, 100);
  static float l[kBlock], r[kBlock];
  std::vector<float> out;
  for (int blk = 0; blk < blocks; ++blk) {
    llm_set_param(static_cast<int>(param), value(blk));
    llm_process(l, r, kBlock);
    out.insert(out.end(), l, l + kBlock);
  }
  return out;
}

static constexpr int kSweepBlocks = 400;

static void testAmplitudeSweepHasNoZipperNoise() {
  PatchBlob b = baseBlob();
  auto level = [](int blk) { return 100.0f - 90.0f * static_cast<float>(blk) / kSweepBlocks; };
  const std::vector<float> swept = renderSweep(b, ParamId::oscA_level, kSweepBlocks, level);
  const std::vector<float> steady = renderSweep(b, ParamId::oscA_level, kSweepBlocks, [](int) { return 100.0f; });
  // Without smoothing the gain would hold each block's value: the same tone with a staircase gain.
  std::vector<float> staircase(steady.size());
  for (size_t i = 0; i < steady.size(); ++i) {
    const long block = (static_cast<long>(i) - 72) / kBlock;  // 72: the output limiter's lookahead
    staircase[i] = steady[i] * level(static_cast<int>(block < 0 ? 0 : block)) * 0.01f;
  }
  const size_t from = 2 * kBlock, to = (kSweepBlocks - 2) * kBlock;
  const double smooth = maxFourthDifference(swept, from, to), stepped = maxFourthDifference(staircase, from, to);
  const double tone = maxFourthDifference(steady, from, to);
  std::fprintf(stderr, "amplitude sweep: smoothed %.3g, staircase %.3g, tone alone %.3g\n", smooth, stepped, tone);
  CHECK(stepped > 20.0 * tone);       // the measurement can see zipper noise
  CHECK(smooth < 0.1 * stepped);      // and the engine has at least 20 dB less of it
}

static void testPositionSweepHasNoZipperNoise() {
  PatchBlob b = baseBlob();
  b.engine.oscA_table = static_cast<int32_t>(Wavetable::fm_1_1);  // its first two frames are both smooth, unlike basic-shapes
  const float last = 100.0f / (kTableFramesForTest - 1);  // from the first frame to the second one
  auto position = [&](int blk) { return last * static_cast<float>(blk) / kSweepBlocks; };
  const std::vector<float> swept = renderSweep(b, ParamId::oscA_position, kSweepBlocks, position);
  const std::vector<float> first = renderSweep(b, ParamId::oscA_position, kSweepBlocks, [](int) { return 0.0f; });
  const std::vector<float> second = renderSweep(b, ParamId::oscA_position, kSweepBlocks, [&](int) { return last; });
  // Frames are blended linearly, so holding each block's position means holding each block's blend.
  std::vector<float> staircase(first.size());
  for (size_t i = 0; i < first.size(); ++i) {
    const long block = (static_cast<long>(i) - 72) / kBlock;
    const float mix = position(static_cast<int>(block < 0 ? 0 : block)) / last;
    staircase[i] = first[i] + (second[i] - first[i]) * mix;
  }
  const size_t from = 2 * kBlock, to = (kSweepBlocks - 2) * kBlock;
  const double smooth = maxFourthDifference(swept, from, to), stepped = maxFourthDifference(staircase, from, to);
  const double ends = std::fmax(maxFourthDifference(first, from, to), maxFourthDifference(second, from, to));
  std::fprintf(stderr, "position sweep: smoothed %.3g, staircase %.3g, static frames %.3g\n", smooth, stepped, ends);
  CHECK(stepped > 20.0 * ends);
  CHECK(smooth < 0.1 * stepped);
}

static void testCutoffSweepHasNoZipperNoise() {
  // The tone passes a low-pass whose cutoff sweeps over three octaves around it, a step at a time. A filter that
  // jumped would put a click on the tone; a smoothed one leaves the fourth difference at the tone's own.
  PatchBlob b = baseBlob();
  b.engine.filter_resonance = 40.0f;
  auto cutoff = [](int blk) { return 300.0f * std::exp2(5.0f * static_cast<float>(blk) / kSweepBlocks); };
  const std::vector<float> swept = renderSweep(b, ParamId::filter_cutoff, kSweepBlocks, cutoff);
  const std::vector<float> tone = renderSweep(b, ParamId::filter_cutoff, kSweepBlocks, [](int) { return 20000.0f; });
  const size_t from = 2 * kBlock, to = (kSweepBlocks - 2) * kBlock;
  const double smooth = maxFourthDifference(swept, from, to), alone = maxFourthDifference(tone, from, to);
  std::fprintf(stderr, "cutoff sweep: swept %.3g, tone alone %.3g\n", smooth, alone);
  CHECK(smooth < 3.0 * alone);
}

static void testLfoTremoloHasNoZipperNoise() {
  // An LFO runs at the control rate: its steps must be smoothed too. Tremolo of the tone by LFO2 at 6 Hz, against the
  // staircase of the same analytic LFO held for each 32-sample interval.
  PatchBlob b = baseBlob();
  b.engine.lfo2_shape = static_cast<int32_t>(LfoShape::sine);
  b.engine.lfo2_rate = 6.0f;
  setSlot(b, 0, ModSource::lfo2, ModDestination::amp, 100.0f);
  start(b);
  llm_note_on(69, 100);
  const std::vector<float> swept = capture(1.5).l;
  PatchBlob plain = baseBlob();
  start(plain);
  llm_note_on(69, 100);
  const std::vector<float> steady = capture(1.5).l;
  std::vector<float> staircase(steady.size());
  for (size_t i = 0; i < steady.size(); ++i) {
    const long tick = (static_cast<long>(i) - kLatency) / kInterval;
    const double t = static_cast<double>(tick < 0 ? 0 : tick) * kInterval / kSr;
    staircase[i] = static_cast<float>(steady[i] * (1.0 + std::sin(2.0 * kPi * 6.0 * t)));
  }
  const size_t from = kSr / 4, to = static_cast<size_t>(kSr);
  const double smooth = maxFourthDifference(swept, from, to), stepped = maxFourthDifference(staircase, from, to);
  const double tone = maxFourthDifference(steady, from, to);
  std::fprintf(stderr, "tremolo: smoothed %.3g, staircase %.3g, tone alone %.3g\n", smooth, stepped, tone);
  CHECK(stepped > 20.0 * tone);
  CHECK(smooth < 0.1 * stepped);
}

int main() {
  testLfo2SineMovesThePan();
  testTriangleSawAndSquareFollowTheirDefinitions();
  testSampleAndHoldHoldsOneRandomValuePerCycle();
  testSmoothRandomMovesWithoutJumps();
  testFreeRateIsInHertz();
  testSyncedLfosFollowTheTempoAndEveryDivision();
  testLfo1RetriggerRestartsTheCycleOnEachNote();
  testLfo1WithoutRetriggerRunsFreeAcrossNotes();
  testLfo1FadeInRampsTheDepth();
  testMonoTakeoverLeavesAFreeLfo1Alone();
  testModWheelIsAUnipolarSourceThatIsClampedAndIgnoresNaN();
  testLfo1RateDestinationScalesTheRateByFourOctavesAtFullAmount();
  testVelocityIsUnipolar();
  testEnvelopeSourcesFollowTheirEnvelopes();
  testNoteSourceIsBipolarAroundMiddleCAndFiveOctavesIsFullScale();
  testNoteRandomIsFixedPerNoteAndDiffersBetweenNotes();
  testDriftIsABipolarSlowWanderIndependentOfVoiceDrift();
  testSlotsSumOnOneDestination();
  testPitchDestinationsSpanPlusMinusTwentyFourSemitones();
  testPositionDestinationsSpanTheWholeTable();
  testLevelDestinationsAreInPercentagePointsAndClamp();
  testFmDestinationIsInPointsOfTheFmRange();
  testFilterDestinations();
  testPanDestinationMovesFullLeftToFullRight();
  testAmpDestinationIsAGainAroundUnity();
  testHardwiredRoutesMatchTheirSlotEquivalents();
  testVelocityToAmpIsHardwired();
  testLfo2SweepsTheFilterCutoff();
  testAmplitudeSweepHasNoZipperNoise();
  testPositionSweepHasNoZipperNoise();
  testCutoffSweepHasNoZipperNoise();
  testLfoTremoloHasNoZipperNoise();
  return finish();
}
