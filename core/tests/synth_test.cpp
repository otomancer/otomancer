// Native behaviour tests of the core, through the C ABI only (the seam hosts use).
#include <cmath>
#include <cstdint>
#include <cstring>
#include <initializer_list>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kBlock = 128;

// Renders `seconds` of audio and returns the peak; optionally counts rising zero crossings.
struct Render {
  float peak = 0.0f;
  int risingCrossings = 0;
  bool finite = true;
};

static Render render(float seconds, float* prevSample = nullptr) {
  static float l[kBlock], r[kBlock];
  Render out;
  float prev = prevSample ? *prevSample : 0.0f;
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    for (int i = 0; i < kBlock; ++i) {
      if (!std::isfinite(l[i]) || !std::isfinite(r[i])) out.finite = false;
      const float a = std::fabs(l[i]);
      if (a > out.peak) out.peak = a;
      if (prev <= 0.0f && l[i] > 0.0f) ++out.risingCrossings;
      prev = l[i];
    }
  }
  if (prevSample) *prevSample = prev;
  return out;
}

static void freshEngine() {
  llm_init(kSr);
  llm_all_notes_off();
}

static void testSilentUntilNoteOn() {
  freshEngine();
  CHECK(render(0.1f).peak == 0.0f);
  CHECK(llm_active_voices() == 0);
}

static void testNoteOnIsAudibleAtTheRightPitch() {
  freshEngine();
  llm_note_on(69, 100);  // A4 = 440 Hz
  render(0.2f);          // past the attack
  const Render r = render(1.0f);
  CHECK(r.finite);
  CHECK(r.peak > 0.05f && r.peak < 1.5f);
  CHECK(r.risingCrossings >= 438 && r.risingCrossings <= 442);
  CHECK(llm_active_voices() == 1);
}

static void testNoteOffReleasesToSilence() {
  freshEngine();
  llm_note_on(60, 100);
  render(0.3f);
  llm_note_off(60);
  render(0.05f);
  CHECK(llm_active_voices() == 1);  // still releasing
  render(0.6f);                     // default release 300 ms = 60 dB fall
  CHECK(llm_active_voices() == 0);
  CHECK(render(0.1f).peak == 0.0f);
}

static void testVelocityScalesLoudnessByAmpEnvVelocity() {
  freshEngine();
  llm_note_on(60, 127);
  render(0.2f);
  const float loud = render(0.1f).peak;
  freshEngine();
  llm_note_on(60, 32);
  render(0.2f);
  const float soft = render(0.1f).peak;
  CHECK(loud > soft * 1.3f);  // ampEnv.velocity default 50 %: 1 - 0.5 * (1 - 32/127) ~ 0.63 of full
  CHECK(soft > 0.0f);
}

static void setP(ParamId id, float v) { llm_set_param(static_cast<int>(id), v); }

static void testPolyphonyIsCappedAtTheCompileTimeMaximum() {
  freshEngine();
  CHECK(llm_max_voices() == 16);
  for (int n = 0; n < 20; ++n) llm_note_on(40 + n, 100);
  render(0.05f);
  CHECK(llm_active_voices() == 16);
}

// Stealing is observable through which note is still held after everything else is released.
static void releaseAllExcept(int keep) {
  setP(ParamId::ampEnv_release, 1.0f);
  for (int n = 40; n <= 70; ++n)
    if (n != keep) llm_note_off(n);
}

static void testStealingTakesTheOldestHeldVoice() {
  freshEngine();
  for (int n = 40; n < 56; ++n) llm_note_on(n, 100);
  render(0.05f);
  llm_note_on(60, 100);  // steals note 40, the oldest
  render(0.05f);
  CHECK(llm_active_voices() == 16);
  releaseAllExcept(40);  // 40 was stolen: nothing is left held
  render(0.2f);
  CHECK(llm_active_voices() == 0);
}

static void testStealingPrefersAReleasedVoiceOverTheOldest() {
  freshEngine();
  setP(ParamId::ampEnv_release, 5000.0f);
  for (int n = 40; n < 56; ++n) llm_note_on(n, 100);
  render(0.05f);
  llm_note_off(50);  // releasing, but still sounding
  render(0.01f);
  llm_note_on(60, 100);  // steals the released 50, not the oldest 40
  render(0.05f);
  CHECK(llm_active_voices() == 16);
  releaseAllExcept(40);  // 40 survived the steal: it is still held
  render(0.2f);
  CHECK(llm_active_voices() == 1);
}

// Largest sample-to-sample step over 20 ms after a moment at which a note-on may steal a voice. All 16 voices are
// sines of the same note and phase, and the moment is a waveform peak, where a hard cut would jump the most.
static float maxStepAfterNoteOn(bool extraNote) {
  freshEngine();
  setP(ParamId::oscA_position, 0.0f);  // sine
  setP(ParamId::ampEnv_sustain, 100.0f);
  for (int n = 0; n < 16; ++n) llm_note_on(40, 127);  // 82.4 Hz: 582.5 samples per period at 48 kHz
  static float l[16384], r[16384];
  llm_process(l, r, 582 * 20 + 146);  // a quarter period past a zero crossing: a peak
  float prev = l[582 * 20 + 145];
  if (extraNote) llm_note_on(60, 127);
  llm_process(l, r, 960);
  float maxStep = 0.0f;
  for (int i = 0; i < 960; ++i) {
    maxStep = std::fmax(maxStep, std::fabs(l[i] - prev));
    prev = l[i];
  }
  return maxStep;
}

static void testStolenVoiceFadesInsteadOfClicking() {
  const float natural = maxStepAfterNoteOn(false);
  const float stolen = maxStepAfterNoteOn(true);
  CHECK(natural > 0.0f);
  CHECK(stolen < natural * 1.5f);  // a hard cut would add a step of 1/16 of the peak, about 6x the natural step
}

static void testAllNotesOffReleasesEverything() {
  freshEngine();
  for (int n = 50; n < 55; ++n) llm_note_on(n, 100);
  render(0.1f);
  CHECK(llm_active_voices() == 5);
  llm_all_notes_off();
  render(0.7f);
  CHECK(llm_active_voices() == 0);
}

static void loadBlob(const PatchBlob& blob, int* result = nullptr) {
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  const int rc = llm_load_patch(0);
  if (result) *result = rc;
}

static int crossingsOfA4() {
  llm_note_on(69, 100);
  render(0.2f);
  const int c = render(1.0f).risingCrossings;
  llm_all_notes_off();
  render(0.7f);
  return c;
}

static void testLoadPatchReadsTheGeneratedBinaryLayout() {
  freshEngine();
  CHECK(llm_patch_size() == static_cast<int>(sizeof(PatchBlob)));
  PatchBlob blob;
  setDefaults(blob);
  blob.engine.oscA_octave = 1;
  int rc = -99;
  loadBlob(blob, &rc);
  CHECK(rc == 0);
  const int c = crossingsOfA4();
  CHECK(c >= 878 && c <= 882);  // one octave up: 880 Hz
}

static void testLoadPatchRejectsAForeignSchemaVersion() {
  freshEngine();
  PatchBlob blob;
  setDefaults(blob);
  blob.engine.oscA_octave = 1;
  blob.schemaVersion = 2;
  int rc = 0;
  loadBlob(blob, &rc);
  CHECK(rc < 0);
  const int c = crossingsOfA4();
  CHECK(c >= 438 && c <= 442);  // the previous (default) Patch is still in force
}

// llm_load_patch_sized: the host says how many bytes of the staging buffer it wrote (docs/adr/0003).
static void testLoadPatchSizedTakesTheFullBlobAndRejectsOtherLengths() {
  freshEngine();
  PatchBlob blob;
  setDefaults(blob);
  blob.engine.oscA_octave = 1;
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch_sized(0, llm_patch_size()) == 0);
  int c = crossingsOfA4();
  CHECK(c >= 878 && c <= 882);

  freshEngine();
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch_sized(0, llm_patch_size() - 4) < 0);  // shorter than its own schemaVersion
  CHECK(llm_load_patch_sized(0, llm_patch_size() + 4) < 0);  // longer
  CHECK(llm_load_patch_sized(0, 0) < 0);
  CHECK(llm_load_patch_sized(0, -1) < 0);
  c = crossingsOfA4();
  CHECK(c >= 438 && c <= 442);  // the previous (default) Patch is still in force

  blob.schemaVersion = kSchemaVersion + 1;  // a newer schemaVersion, full length
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch_sized(0, llm_patch_size()) < 0);
}

static void testLoadPatchClampsEveryField() {
  freshEngine();
  PatchBlob blob;
  setDefaults(blob);
  blob.engine.oscA_octave = 1000;                       // clamps to +3
  blob.engine.oscA_level = std::nanf("");               // falls back to the default
  blob.engine.voice_level = 1e30f;                      // clamps to +6 dB
  blob.engine.ampEnv_attack = -5.0f;                    // clamps to 0.5 ms
  blob.engine.oscA_table = -7;                          // clamps to table 0
  blob.macros[0].targetCount = 99;
  blob.macros[0].targets[0].param = 12345;
  blob.pattern.stepCount = 1000;
  blob.tempo = 1e9f;
  loadBlob(blob);
  llm_note_on(48, 127);
  render(0.2f);
  const Render r = render(0.3f);
  CHECK(r.finite);
  CHECK(r.peak > 0.05f && r.peak < 4.0f);
  llm_all_notes_off();
  render(0.7f);
  CHECK(llm_active_voices() == 0);
}

// Every 4-byte field after schemaVersion is filled with hostile bit patterns (NaN, +-inf, INT_MAX, rotating).
// The core writes the accepted Patch back into the slot buffer, so the test reads it back and checks every field
// against the ranges the schema generates (not against the sanitizer's own code).
static void testLoadPatchClampsEveryFieldOfAHostileBlob() {
  freshEngine();
  static const uint32_t kHostile[4] = {0x7fc00000u, 0x7f800000u, 0xff800000u, 0x7fffffffu};
  unsigned char raw[sizeof(PatchBlob)];
  for (std::size_t off = 0; off < sizeof(raw); off += 4) {
    const uint32_t word = off == 0 ? static_cast<uint32_t>(kSchemaVersion) : kHostile[(off / 4) % 4];
    std::memcpy(raw + off, &word, 4);
  }
  std::memcpy(llm_patch_buffer(0), raw, sizeof(raw));
  CHECK(llm_load_patch(0) == 0);
  PatchBlob b;
  std::memcpy(&b, llm_patch_buffer(0), sizeof(b));
  const unsigned char* base = reinterpret_cast<const unsigned char*>(&b);

  auto inRange = [&](const ParamInfo& p, int offset) {
    float v;
    if (p.type == ParamType::Float) {
      std::memcpy(&v, base + offset, 4);
    } else {
      int32_t i;
      std::memcpy(&i, base + offset, 4);
      v = static_cast<float>(i);
      CHECK(v == std::floor(v));
    }
    return std::isfinite(v) && v >= p.min && v <= p.max;
  };
  for (const ParamInfo& p : kParams) CHECK(inRange(p, p.offset));
  for (const ParamInfo& p : kExtraFields) {
    if (std::strncmp(p.id, "steps[k].", 9) == 0) {
      for (int k = 0; k < kStepCapacity; ++k) CHECK(inRange(p, p.offset + k * static_cast<int>(sizeof(PatternStep))));
    } else {
      CHECK(inRange(p, p.offset));
    }
  }
  for (const Macro& m : b.macros) {
    CHECK(std::isfinite(m.value) && m.value >= kMacroValueMin && m.value <= kMacroValueMax);
    CHECK(m.targetCount >= 0 && m.targetCount <= kMacroTargetCapacity);
    for (const MacroTarget& t : m.targets) {
      CHECK(t.param == kNoParam || (t.param >= 0 && t.param < kParamCount && kParams[t.param].type == ParamType::Float));
      CHECK(std::isfinite(t.amount) && t.amount >= kMacroAmountMin && t.amount <= kMacroAmountMax);
    }
  }
  const Pattern& pt = b.pattern;
  CHECK(pt.mode >= 0 && pt.mode < kPatternModeCount);
  CHECK(pt.order >= 0 && pt.order < kPatternOrderCount);
  CHECK(pt.division >= 0 && pt.division < kPatternDivisionCount);
  CHECK(pt.chordLength >= 1 && pt.chordLength <= kChordCapacity);
  CHECK(pt.stepCount >= 1 && pt.stepCount <= kStepCapacity);
  for (int32_t c : pt.chord) CHECK(c >= kChordItemMin && c <= kChordItemMax);

  // And the engine survives it.
  llm_note_on(60, 100);
  CHECK(render(0.2f).finite);
}

// Peak of the left channel over `seconds` (a window long enough for several periods of a sine).
static float windowPeak(float seconds) { return render(seconds).peak; }

static void testDecayReachesSustainInTheDecayTime() {
  freshEngine();
  setP(ParamId::oscA_position, 0.0f);  // sine: the peak follows the envelope
  setP(ParamId::ampEnv_attack, 0.5f);
  setP(ParamId::ampEnv_decay, 300.0f);
  setP(ParamId::ampEnv_sustain, 80.0f);
  llm_note_on(60, 127);
  render(0.096f);                         // to 100 ms
  const float at100 = windowPeak(0.008f);  // 96..104 ms
  render(0.236f);                          // to 340 ms: past the 300 ms decay
  const float settled = windowPeak(0.008f);
  render(0.5f);
  const float sustained = windowPeak(0.008f);
  CHECK_NEAR(settled / sustained, 1.0, 0.002);  // reached sustain by 300 ms
  // At 100 ms the envelope is still falling: delta = 0.2 * 10^(-1) = 0.02, about 2.5 % above sustain.
  // (If decay meant "60 dB in decay ms" the level would already be at sustain by ~30 ms.)
  CHECK(at100 / sustained > 1.015);
  CHECK(at100 / sustained < 1.04);
}

static void testProcessClampsItsArguments() {
  freshEngine();
  llm_note_on(60, 100);
  static float buf[4096];
  float other[8] = {7, 7, 7, 7, 7, 7, 7, 7};
  llm_process(nullptr, nullptr, 128);     // null pointers: nothing happens
  llm_process(buf, nullptr, 128);
  llm_process(nullptr, buf, 128);
  CHECK(other[0] == 7);
  const int maxFrames = llm_max_block_frames();
  CHECK(maxFrames >= 128 && maxFrames < 4096 - 16);
  static float guardL[4096], guardR[4096];
  for (int i = 0; i < 4096; ++i) guardL[i] = guardR[i] = 7.0f;
  llm_process(guardL, guardR, 1000000);   // clamped to the maximum block size
  CHECK(guardL[maxFrames - 1] != 7.0f);
  CHECK(guardL[maxFrames] == 7.0f && guardR[maxFrames] == 7.0f);  // nothing written past the limit
  llm_process(guardL, guardR, -5);        // negative: nothing rendered
  llm_process(guardL, guardR, 0);
}

static void testSetParamClampsAndIgnoresBadIds() {
  freshEngine();
  // voice.level +1000 dB clamps to +6 dB: 20 dB (10x) above the default (-14 dB). A quiet oscillator keeps the
  // loud case under the output limiter.
  setP(ParamId::oscA_level, 20.0f);
  llm_note_on(60, 127);
  render(0.2f);
  const float base = render(0.1f).peak;
  setP(ParamId::voice_level, 1000.0f);
  render(0.1f);
  const float loud = render(0.1f).peak;
  CHECK_NEAR(loud / base, 10.0, 0.03);
  setP(ParamId::voice_level, -1000.0f);  // clamps to -24 dB
  render(0.1f);
  CHECK_NEAR(render(0.1f).peak / base, 0.3162, 0.01);  // -24 dB is 10 dB below the default
  setP(ParamId::voice_level, std::nanf(""));  // NaN falls back to the default, -14 dB
  render(0.1f);
  CHECK_NEAR(render(0.1f).peak / base, 1.0, 0.03);
  llm_set_param(-1, 5.0f);       // unknown ids are ignored
  llm_set_param(100000, 5.0f);
  render(0.1f);
  CHECK_NEAR(render(0.1f).peak / base, 1.0, 0.03);
  llm_all_notes_off();
  render(0.7f);
}

static void testSetParamRoundsIntegers() {
  freshEngine();
  setP(ParamId::oscA_octave, 0.6f);  // rounds to +1
  const int c = crossingsOfA4();
  CHECK(c >= 878 && c <= 882);
  setP(ParamId::oscA_octave, 50.0f);  // clamps to +3: 8 x 440 Hz
  const int c3 = crossingsOfA4();
  CHECK(c3 >= 3515 && c3 <= 3525);
}

static void testPlaysInTuneAtTheHighestSampleRates() {
  for (const float sr : {176400.0f, 192000.0f}) {
    freshEngine();
    llm_init(sr);
    llm_note_on(69, 100);
    float l[kBlock], r[kBlock];
    const int blocks = static_cast<int>(sr * 1.2f) / kBlock;
    int crossings = 0, first = -1, last = -1;
    float prev = 0.0f;
    for (int b = 0; b < blocks; ++b) {
      llm_process(l, r, kBlock);
      for (int i = 0; i < kBlock; ++i) {
        const int n = b * kBlock + i;
        if (b > blocks / 10 && prev <= 0.0f && l[i] > 0.0f) {
          if (first < 0) first = n;
          last = n;
          ++crossings;
        }
        prev = l[i];
      }
    }
    CHECK(crossings > 400);
    CHECK_NEAR(static_cast<double>(crossings - 1) * sr / static_cast<double>(last - first), 440.0, 0.01);
  }
}

static void testInitClampsTheSampleRate() {
  llm_init(1000.0f);  // clamps to 44.1 kHz
  llm_note_on(69, 100);
  float l[kBlock], r[kBlock];
  int crossings = 0;
  float prev = 0.0f;
  for (int b = 0; b < 400; ++b) {  // 400 x 128 / 44100 = 1.161 s
    llm_process(l, r, kBlock);
    for (int i = 0; i < kBlock; ++i) {
      if (b > 40 && prev <= 0.0f && l[i] > 0.0f) ++crossings;
      prev = l[i];
    }
  }
  const float seconds = 359.0f * kBlock / 44100.0f;
  CHECK_NEAR(static_cast<float>(crossings) / seconds, 440.0, 0.01);
  llm_init(1e9f);  // clamps to 192 kHz, and must not crash
  llm_note_on(69, 100);
  llm_process(l, r, kBlock);
}

static void testNoteArgumentsAreClamped() {
  freshEngine();
  llm_note_on(-5, 0);
  llm_note_on(9999, 100000);
  render(0.05f);
  llm_note_off(-1);
  llm_note_off(1 << 30);
  float l[kBlock], r[kBlock];
  llm_process(l, r, -3);  // negative frame counts render nothing
  CHECK(render(0.01f).finite);
  CHECK(llm_active_voices() == 2);
}

// The effective values the host reads back: pre-modulation, in real units, indexed by the generated numeric id.
static void testEffectiveParamsReportWhatTheCoreHolds() {
  llm_init(kSr);
  CHECK(llm_param_count() == kParamCount);
  for (int i = 0; i < kParamCount; ++i) CHECK(llm_effective_param(i) == kParams[i].defaultValue);

  llm_set_param(2, -3.0f);       // voice.level
  llm_set_param(3, 99.0f);       // voice.bendRange, int, clamped to its range
  CHECK(llm_effective_param(2) == -3.0f);
  CHECK(llm_effective_param(3) == kParams[3].max);

  PatchBlob blob;
  std::memset(&blob, 0, sizeof(blob));
  std::memcpy(&blob, llm_patch_buffer(0), sizeof(blob));
  blob.schemaVersion = kSchemaVersion;
  blob.engine.voice_level = 4.0f;
  loadBlob(blob);
  CHECK(llm_effective_param(2) == 4.0f);

  CHECK(llm_effective_param(-1) == 0.0f);  // out-of-range ids read as 0
  CHECK(llm_effective_param(kParamCount) == 0.0f);
}

int main() {
  testSilentUntilNoteOn();
  testNoteOnIsAudibleAtTheRightPitch();
  testNoteOffReleasesToSilence();
  testVelocityScalesLoudnessByAmpEnvVelocity();
  testPolyphonyIsCappedAtTheCompileTimeMaximum();
  testStealingTakesTheOldestHeldVoice();
  testStealingPrefersAReleasedVoiceOverTheOldest();
  testStolenVoiceFadesInsteadOfClicking();
  testAllNotesOffReleasesEverything();
  testLoadPatchReadsTheGeneratedBinaryLayout();
  testLoadPatchRejectsAForeignSchemaVersion();
  testLoadPatchSizedTakesTheFullBlobAndRejectsOtherLengths();
  testLoadPatchClampsEveryField();
  testLoadPatchClampsEveryFieldOfAHostileBlob();
  testDecayReachesSustainInTheDecayTime();
  testProcessClampsItsArguments();
  testSetParamClampsAndIgnoresBadIds();
  testSetParamRoundsIntegers();
  testInitClampsTheSampleRate();
  testPlaysInTuneAtTheHighestSampleRates();
  testNoteArgumentsAreClamped();
  testEffectiveParamsReportWhatTheCoreHolds();
  return finish();
}
