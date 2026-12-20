// Native behaviour tests of the voice section (poly/mono/legato, glide, pitch bend, pan spread, stealing order),
// through the C ABI only.
#include <cmath>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kBlock = 128;
// The output limiter is always on: the tests run the voices 24 dB down so that nothing nears full scale (up to 16 voices sound together), and the
// capture helpers undo that gain, so every expectation below is in unit-level terms.
static constexpr float kTestLevelDb = -24.0f;
static constexpr float kTestUnit = 0.063095734f;
static constexpr double kPi = 3.14159265358979323846;

static void setP(ParamId id, float v) { llm_set_param(static_cast<int>(id), v); }
static double noteHz(double note) { return 440.0 * std::pow(2.0, (note - 69.0) / 12.0); }

// A steady sine voice with the filter wide open and no panning, so that frequency and level are what the notes say.
static void freshEngine() {
  llm_init(kSr);
  llm_all_notes_off();
  llm_pitch_bend(0.0f);
  setP(ParamId::ampEnv_attack, 0.5f);
  setP(ParamId::ampEnv_sustain, 100.0f);
  setP(ParamId::ampEnv_velocity, 0.0f);
  setP(ParamId::voice_level, kTestLevelDb);
  setP(ParamId::voice_drift, 0.0f);
  setP(ParamId::voice_panSpread, 0.0f);
  setP(ParamId::oscA_level, 100.0f);
  setP(ParamId::oscA_table, 0.0f);
  setP(ParamId::oscA_position, 0.0f);
  setP(ParamId::filter_cutoff, 20000.0f);
  setP(ParamId::filter_resonance, 0.0f);
  setP(ParamId::filter_keytrack, 0.0f);
}

struct Stereo {
  std::vector<float> l, r;
};

static Stereo capture(float seconds) {
  static float l[kBlock], r[kBlock];
  Stereo out;
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    for (int i = 0; i < kBlock; ++i) {
      out.l.push_back(l[i] / kTestUnit);
      out.r.push_back(r[i] / kTestUnit);
    }
  }
  return out;
}

static void run(float seconds) { capture(seconds); }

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

static double peak(const std::vector<float>& x) {
  double p = 0.0;
  for (float v : x) p = std::fmax(p, std::fabs(v));
  return p;
}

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

// ---- Mode: poly, mono, legato ---------------------------------------------------------------------------------

static void testPolyStacksNotes() {
  freshEngine();
  llm_note_on(60, 100);
  llm_note_on(64, 100);
  run(0.05f);
  CHECK(llm_active_voices() == 2);
}

static void testMonoPlaysOneVoiceAtATimeWithTheLastNote() {
  freshEngine();
  setP(ParamId::voice_mode, 1.0f);
  llm_note_on(60, 100);
  run(0.05f);
  llm_note_on(67, 100);
  run(0.1f);
  CHECK(llm_active_voices() == 1);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(67), 0.005);
}

static void testMonoReturnsToTheHeldNoteWhenTheLastIsReleased() {
  for (int mode : {1, 2}) {
    freshEngine();
    setP(ParamId::voice_mode, static_cast<float>(mode));
    llm_note_on(60, 100);
    llm_note_on(67, 100);
    run(0.05f);
    llm_note_off(67);  // 60 is still down: back to it
    run(0.05f);
    CHECK(llm_active_voices() == 1);
    CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(60), 0.005);
    llm_note_off(60);  // nothing held: release
    run(1.0f);
    CHECK(llm_active_voices() == 0);
  }
}

static void testMonoReleasingAnOlderKeyDoesNotChangeThePitch() {
  freshEngine();
  setP(ParamId::voice_mode, 1.0f);
  llm_note_on(60, 100);
  llm_note_on(67, 100);
  run(0.05f);
  llm_note_off(60);
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(67), 0.005);
  CHECK(llm_active_voices() == 1);
}

// A decaying envelope exposes a retrigger: the level jumps back up when the attack restarts.
static double levelAfterSecondNote(int mode) {
  freshEngine();
  setP(ParamId::voice_mode, static_cast<float>(mode));
  setP(ParamId::ampEnv_decay, 100.0f);
  setP(ParamId::ampEnv_sustain, 30.0f);
  llm_note_on(60, 100);
  run(1.0f);  // settled at 30 %
  llm_note_on(64, 100);  // overlapping
  run(0.001f);
  return peak(capture(0.004f).l);
}

static void testMonoRetriggersAndLegatoDoesNot() {
  CHECK(levelAfterSecondNote(1) > 0.8);                // mono: the envelope starts again
  CHECK_NEAR(levelAfterSecondNote(2), 0.3, 0.03);      // legato: it carries on from sustain
}

static void testReturningToAHeldKeyRetriggersInMonoOnly() {
  for (int mode : {1, 2}) {
    freshEngine();
    setP(ParamId::voice_mode, static_cast<float>(mode));
    setP(ParamId::ampEnv_decay, 100.0f);
    setP(ParamId::ampEnv_sustain, 30.0f);
    llm_note_on(60, 100);
    llm_note_on(67, 100);
    run(1.0f);  // settled at 30 %
    llm_note_off(67);
    run(0.001f);
    const double level = peak(capture(0.004f).l);
    if (mode == 1) CHECK(level > 0.8);
    else CHECK_NEAR(level, 0.3, 0.03);
  }
}

static void testAStolenVoiceThatFallsSilentBeforeItsFadeEndsStillStartsTheNewNote() {
  freshEngine();
  setP(ParamId::ampEnv_release, 1.0f);  // silent in about a millisecond: before the 3 ms steal fade is over
  for (int i = 0; i < 16; ++i) llm_note_on(48 + 2 * i, 100);
  run(0.05f);
  llm_note_off(48);
  llm_note_on(100, 100);  // steals the released voice
  run(0.1f);
  CHECK(amplitudeAt(capture(0.3f).l, noteHz(100)) > 0.5);
  CHECK(llm_active_voices() == 16);
}

static void testLegatoRetriggersWhenNothingIsHeld() {
  freshEngine();
  setP(ParamId::voice_mode, 2.0f);
  setP(ParamId::ampEnv_decay, 100.0f);
  setP(ParamId::ampEnv_sustain, 30.0f);
  setP(ParamId::ampEnv_release, 1000.0f);
  llm_note_on(60, 100);
  run(1.0f);
  llm_note_off(60);
  run(0.05f);
  llm_note_on(64, 100);  // the old note is only releasing: this is a fresh phrase
  run(0.001f);
  CHECK(peak(capture(0.004f).l) > 0.8);
  CHECK(llm_active_voices() == 1);
}

// ---- Glide -----------------------------------------------------------------------------------------------------

static void testGlideSlidesLinearlyInSemitonesOverTheGlideTime() {
  freshEngine();
  setP(ParamId::voice_mode, 1.0f);
  setP(ParamId::voice_glide, 500.0f);
  llm_note_on(60, 100);
  run(0.6f);
  CHECK_NEAR(measureHz(capture(0.1f).l), noteHz(60), 0.005);  // the first note does not glide from anywhere
  llm_note_on(72, 100);
  run(0.24f);
  const double mid = measureHz(capture(0.02f).l);  // 250 ms in: halfway, 66 semitones
  CHECK_NEAR(mid, noteHz(66), 0.04);
  run(0.3f);
  CHECK_NEAR(measureHz(capture(0.1f).l), noteHz(72), 0.005);
}

static void testGlideInPolySlidesFromTheLastNotePlayed() {
  freshEngine();
  setP(ParamId::voice_glide, 500.0f);
  llm_note_on(60, 100);
  run(0.1f);
  llm_note_off(60);
  run(0.05f);
  llm_note_on(72, 100);
  CHECK_NEAR(measureHz(capture(0.03f).l), noteHz(60), 0.07);  // still near the start: below 61 semitones
  run(0.6f);
  CHECK_NEAR(measureHz(capture(0.1f).l), noteHz(72), 0.005);
}

static void testNoGlideMeansInstantPitch() {
  freshEngine();
  setP(ParamId::voice_mode, 1.0f);
  llm_note_on(60, 100);
  run(0.1f);
  llm_note_on(72, 100);
  run(0.02f);
  CHECK_NEAR(measureHz(capture(0.1f).l), noteHz(72), 0.005);
}

// ---- Pitch bend -------------------------------------------------------------------------------------------------

static void testPitchBendMovesPitchByTheBendRange() {
  freshEngine();
  llm_note_on(69, 100);
  run(0.1f);
  llm_pitch_bend(1.0f);  // default range: 2 semitones
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(71), 0.003);
  llm_pitch_bend(-0.5f);
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(68), 0.003);
  setP(ParamId::voice_bendRange, 12.0f);
  llm_pitch_bend(0.5f);
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(75), 0.003);
  setP(ParamId::voice_bendRange, 0.0f);
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(69), 0.003);
}

static void testPitchBendAppliesToLaterNotesAndIsClamped() {
  freshEngine();
  llm_pitch_bend(1.0f);
  llm_note_on(69, 100);
  run(0.1f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(71), 0.003);
  llm_pitch_bend(50.0f);  // beyond the range of the control: clamped to +1
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(71), 0.003);
  llm_pitch_bend(std::nanf(""));  // junk is ignored
  run(0.05f);
  CHECK_NEAR(measureHz(capture(0.3f).l), noteHz(71), 0.003);
}

// ---- Pan spread -------------------------------------------------------------------------------------------------

static void testPanSpreadZeroIsCentred() {
  freshEngine();
  llm_note_on(60, 100);
  llm_note_on(67, 100);
  run(0.1f);
  const Stereo s = capture(0.3f);
  for (size_t i = 0; i < s.l.size(); ++i) CHECK(s.l[i] == s.r[i]);
}

static void testPanSpreadSpreadsSuccessiveVoicesAtConstantPower() {
  double ratio100[2] = {};
  double ratio50[2] = {};
  double power100[2] = {};
  for (float spread : {0.0f, 50.0f, 100.0f}) {
    freshEngine();
    setP(ParamId::voice_panSpread, spread);
    llm_note_on(60, 100);
    llm_note_on(67, 100);
    run(0.1f);
    const Stereo s = capture(0.4f);
    for (int v = 0; v < 2; ++v) {
      const int note = v == 0 ? 60 : 67;
      const double l = amplitudeAt(s.l, noteHz(note)), r = amplitudeAt(s.r, noteHz(note));
      if (spread == 100.0f) {
        ratio100[v] = l / r;
        power100[v] = l * l + r * r;
      }
      if (spread == 50.0f) ratio50[v] = l / r;
      if (spread == 0.0f) {
        CHECK_NEAR(l, r, 0.01);
        CHECK_NEAR(l * l + r * r, 2.0, 0.02);  // the level of a centred voice is unchanged by panning
      }
    }
  }
  CHECK((ratio100[0] - 1.0) * (ratio100[1] - 1.0) < 0.0);  // the two voices sit on opposite sides
  CHECK(std::fabs(std::log(ratio100[0])) > std::fabs(std::log(ratio50[0])));
  CHECK(std::fabs(std::log(ratio100[1])) > std::fabs(std::log(ratio50[1])));
  CHECK_NEAR(power100[0], 2.0, 0.03);  // equal power across the field
  CHECK_NEAR(power100[1], 2.0, 0.03);
}

// ---- Stealing ---------------------------------------------------------------------------------------------------

// Sixteen held notes two semitones apart (far enough apart to tell their tones apart in a spectrum).
static int spacedNote(int i) { return 48 + 2 * i; }

static void testStealingTakesTheOldestReleasedVoiceBeforeAnyOther() {
  freshEngine();
  setP(ParamId::ampEnv_release, 20000.0f);
  for (int i = 0; i < 16; ++i) llm_note_on(spacedNote(i), 100);
  run(0.05f);
  llm_note_off(spacedNote(5));  // released first, but started later
  llm_note_off(spacedNote(2));  // released second, started earlier: the older released voice is the one taken
  run(0.02f);
  llm_note_on(90, 100);
  run(0.1f);
  const Stereo s = capture(0.4f);
  CHECK(llm_active_voices() == 16);
  CHECK(amplitudeAt(s.l, noteHz(spacedNote(2))) < 0.01);   // stolen
  CHECK(amplitudeAt(s.l, noteHz(spacedNote(5))) > 0.5);    // still releasing slowly
  CHECK(amplitudeAt(s.l, noteHz(spacedNote(0))) > 0.5);    // the oldest held voice was spared
  CHECK(amplitudeAt(s.l, noteHz(90)) > 0.5);
}

static void testStealingTakesTheOldestWhenNothingIsReleased() {
  freshEngine();
  for (int i = 0; i < 16; ++i) llm_note_on(spacedNote(i), 100);
  run(0.05f);
  llm_note_on(90, 100);
  run(0.1f);
  const Stereo s = capture(0.4f);
  CHECK(amplitudeAt(s.l, noteHz(spacedNote(0))) < 0.01);
  CHECK(amplitudeAt(s.l, noteHz(spacedNote(1))) > 0.5);
  CHECK(amplitudeAt(s.l, noteHz(90)) > 0.5);
}

static void testStolenVoiceFadesWithinFiveMilliseconds() {
  freshEngine();
  setP(ParamId::ampEnv_velocity, 100.0f);  // so that the voices other than the stolen one are nearly silent
  llm_note_on(100, 127);                   // the oldest voice: a loud high tone (2.6 kHz)
  for (int i = 1; i < 16; ++i) llm_note_on(48 + 2 * i, 1);
  run(0.2f);
  llm_note_on(90, 1);
  const Stereo s = capture(0.012f);
  const size_t ms = static_cast<size_t>(kSr / 1000.0f);
  const auto peakBetween = [&](size_t fromMs, size_t toMs) {
    return peak(std::vector<float>(s.l.begin() + static_cast<long>(fromMs * ms), s.l.begin() + static_cast<long>(toMs * ms)));
  };
  CHECK(peakBetween(0, 1) > 0.6);   // fading, not cut at once
  CHECK(peakBetween(2, 3) < peakBetween(0, 1) * 0.8);
  CHECK(peakBetween(5, 6) < 0.2);   // gone after the 2-5 ms fade (the rest is the 15 quiet voices)
}

int main() {
  testPolyStacksNotes();
  testMonoPlaysOneVoiceAtATimeWithTheLastNote();
  testMonoReturnsToTheHeldNoteWhenTheLastIsReleased();
  testMonoReleasingAnOlderKeyDoesNotChangeThePitch();
  testMonoRetriggersAndLegatoDoesNot();
  testReturningToAHeldKeyRetriggersInMonoOnly();
  testAStolenVoiceThatFallsSilentBeforeItsFadeEndsStillStartsTheNewNote();
  testLegatoRetriggersWhenNothingIsHeld();
  testGlideSlidesLinearlyInSemitonesOverTheGlideTime();
  testGlideInPolySlidesFromTheLastNotePlayed();
  testNoGlideMeansInstantPitch();
  testPitchBendMovesPitchByTheBendRange();
  testPitchBendAppliesToLaterNotesAndIsClamped();
  testPanSpreadZeroIsCentred();
  testPanSpreadSpreadsSuccessiveVoicesAtConstantPower();
  testStealingTakesTheOldestReleasedVoiceBeforeAnyOther();
  testStealingTakesTheOldestWhenNothingIsReleased();
  testStolenVoiceFadesWithinFiveMilliseconds();
  return finish();
}
