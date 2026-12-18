// Macros through the C ABI: the effective value of a parameter is clamp01(base + sum(amount/100 * position)) in
// normalized space, mapped back through the curve, before modulation, with the positions smoothed at control rate.
#include <cmath>
#include <cstring>

#include "check.h"
#include "llm_synth.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;

static int num(const char* id) {
  for (const ParamInfo& p : kParams)
    if (std::strcmp(p.id, id) == 0) return p.num;
  return -1;
}

static float eff(const char* id) { return llm_effective_param(num(id)); }

static void run(float seconds) {
  static float l[128], r[128];
  const int blocks = static_cast<int>(seconds * kSr) / 128;
  for (int b = 0; b < blocks; ++b) llm_process(l, r, 128);
}

// A Patch with defaults, to which the test adds Macro targets before loading it.
struct Builder {
  PatchBlob blob;
  Builder() { setDefaults(blob); }
  void target(int macro, const char* id, float amount) {
    Macro& m = blob.macros[macro];
    m.targets[m.targetCount].param = num(id);
    m.targets[m.targetCount].amount = amount;
    ++m.targetCount;
  }
  void load() {
    llm_init(kSr);
    std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
    CHECK(llm_load_patch(0) == 0);
  }
};

static void testNoTargetsLeaveTheBaseUntouched() {
  Builder b;
  b.blob.macros[0].value = 1.0f;
  b.load();
  CHECK(eff("filter.cutoff") == 12000.0f);
  CHECK(eff("fx.reverb.mix") == 0.0f);
}

static void testOffsetIsAddedInNormalizedSpace() {
  Builder b;
  b.blob.engine.fx_reverb_mix = 20.0f;  // normalized 0.2 of 0..100 %
  b.target(0, "fx.reverb.mix", 50.0f);
  b.blob.macros[0].value = 1.0f;
  b.load();
  CHECK_NEAR(eff("fx.reverb.mix"), 70.0, 1e-5);  // 0.2 + 0.5
}

static void testPositionScalesTheOffsetAndNegativeAmountsGoDown() {
  Builder b;
  b.blob.engine.fx_reverb_mix = 20.0f;
  b.target(0, "fx.reverb.mix", -30.0f);
  b.blob.macros[0].value = 0.5f;
  b.load();
  CHECK_NEAR(eff("fx.reverb.mix"), 5.0, 1e-4);  // 0.2 - 0.30 * 0.5
}

static void testTheResultIsClampedInNormalizedSpace() {
  Builder b;
  b.blob.engine.fx_reverb_mix = 80.0f;
  b.target(0, "fx.reverb.mix", 50.0f);
  b.target(1, "voice.level", -100.0f);  // level base -14 dB is normalized 1/3
  b.blob.macros[0].value = 1.0f;
  b.blob.macros[1].value = 1.0f;
  b.load();
  CHECK(eff("fx.reverb.mix") == 100.0f);
  CHECK(eff("voice.level") == -24.0f);
}

static void testSeveralMacrosOnOneParameterAdd() {
  Builder b;
  b.blob.engine.fx_reverb_mix = 10.0f;
  b.target(0, "fx.reverb.mix", 30.0f);
  b.target(2, "fx.reverb.mix", 20.0f);
  b.blob.macros[0].value = 1.0f;
  b.blob.macros[2].value = 0.5f;
  b.load();
  CHECK_NEAR(eff("fx.reverb.mix"), 50.0, 1e-4);  // 0.10 + 0.30 + 0.10
}

static void testTheOffsetFollowsTheParametersCurve() {
  Builder b;
  b.blob.engine.filter_cutoff = 632.4555f;  // 20 Hz * 1000^0.5: halfway on the log curve
  b.target(0, "filter.cutoff", 20.0f);
  b.blob.macros[0].value = 1.0f;
  b.load();
  CHECK_NEAR(eff("filter.cutoff"), 2517.85, 1e-4);  // 20 * 1000^0.7
}

static void testSettingTheBaseKeepsTheOffset() {
  Builder b;
  b.target(0, "fx.reverb.mix", 25.0f);
  b.blob.macros[0].value = 1.0f;
  b.load();
  llm_set_param(num("fx.reverb.mix"), 40.0f);
  CHECK_NEAR(eff("fx.reverb.mix"), 65.0, 1e-4);
}

static void testPositionsAreSmoothedAtControlRate() {
  Builder b;
  b.target(0, "fx.reverb.mix", 100.0f);
  b.load();
  CHECK(eff("fx.reverb.mix") == 0.0f);
  llm_set_macro(0, 1.0f);
  CHECK(eff("fx.reverb.mix") == 0.0f);  // nothing moves until the core runs
  run(0.003f);
  const float early = eff("fx.reverb.mix");
  CHECK(early > 0.0f && early < 50.0f);  // under way, not there
  run(0.2f);
  CHECK_NEAR(eff("fx.reverb.mix"), 100.0, 1e-4);
  llm_set_macro(0, 0.25f);
  run(0.003f);
  const float down = eff("fx.reverb.mix");
  CHECK(down < 100.0f && down > 25.0f);
  run(0.2f);
  CHECK_NEAR(eff("fx.reverb.mix"), 25.0, 1e-4);
}

static void testBadMacroInputIsHandled() {
  Builder b;
  b.target(0, "fx.reverb.mix", 100.0f);
  b.load();
  llm_set_macro(0, 7.0f);  // clamped to 1
  run(0.2f);
  CHECK_NEAR(eff("fx.reverb.mix"), 100.0, 1e-4);
  llm_set_macro(0, std::nanf(""));  // ignored
  llm_set_macro(-1, 0.0f);
  llm_set_macro(4, 0.0f);
  run(0.2f);
  CHECK_NEAR(eff("fx.reverb.mix"), 100.0, 1e-4);
  llm_set_macro(0, -3.0f);  // clamped to 0
  run(0.2f);
  CHECK_NEAR(eff("fx.reverb.mix"), 0.0, 1e-4);
}

static void testNonFloatAndUnusedTargetsAreIgnored() {
  Builder b;
  Macro& m = b.blob.macros[0];
  m.value = 1.0f;
  m.targetCount = 2;
  m.targets[0].param = num("voice.mode");  // an enum: refused by the core
  m.targets[0].amount = 100.0f;
  m.targets[1].param = kNoParam;
  m.targets[1].amount = 100.0f;
  b.load();
  CHECK(eff("voice.mode") == 0.0f);
}

// The offset is part of the base the voices read: a Macro on voice.level changes what is heard.
static float peakOfNote() {
  static float l[128], r[128];
  llm_note_on(69, 100);
  run(0.2f);
  float peak = 0.0f;
  for (int i = 0; i < 100; ++i) {
    llm_process(l, r, 128);
    for (float s : l) peak = std::fmax(peak, std::fabs(s));
  }
  return peak;
}

static void testMacroOffsetsReachTheSound() {
  Builder plain;
  plain.load();
  const float base = peakOfNote();
  Builder b;
  b.target(0, "voice.level", 100.0f / 3.0f);  // -14 dB + 10 dB
  b.blob.macros[0].value = 1.0f;
  b.load();
  const float louder = peakOfNote();
  CHECK_NEAR(louder / base, 3.1623, 0.01);
}

int main() {
  testNoTargetsLeaveTheBaseUntouched();
  testOffsetIsAddedInNormalizedSpace();
  testPositionScalesTheOffsetAndNegativeAmountsGoDown();
  testTheResultIsClampedInNormalizedSpace();
  testSeveralMacrosOnOneParameterAdd();
  testTheOffsetFollowsTheParametersCurve();
  testSettingTheBaseKeepsTheOffset();
  testPositionsAreSmoothedAtControlRate();
  testBadMacroInputIsHandled();
  testNonFloatAndUnusedTargetsAreIgnored();
  testMacroOffsetsReachTheSound();
  return finish();
}
