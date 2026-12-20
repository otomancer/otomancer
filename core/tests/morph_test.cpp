// Morph and Capture through the C ABI (docs/patch-schema.md, Morph; docs/testing.md, Morph and Capture): the blend rules,
// the 1/1000 position sweep, the Capture rules, tempo, and Leave.
#include <cmath>
#include <cstring>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;

static const ParamInfo* find(const char* id) {
  for (const ParamInfo& p : kParams)
    if (std::strcmp(p.id, id) == 0) return &p;
  return nullptr;
}
static int num(const char* id) { return find(id)->num; }
static float eff(const char* id) { return llm_effective_param(num(id)); }
static float norm(const char* id) { return realToNormalized(*find(id), eff(id)); }

static void run(float seconds) {
  static float l[128], r[128];
  const int blocks = static_cast<int>(seconds * kSr) / 128 + 1;
  for (int b = 0; b < blocks; ++b) llm_process(l, r, 128);
}

static void setReal(PatchBlob& blob, const char* id, float v) {
  const ParamInfo* p = find(id);
  unsigned char* base = reinterpret_cast<unsigned char*>(&blob);
  if (p->type == ParamType::Float)
    std::memcpy(base + p->offset, &v, 4);
  else {
    const int32_t i = static_cast<int32_t>(v);
    std::memcpy(base + p->offset, &i, 4);
  }
}

static void addTarget(PatchBlob& b, int macro, const char* id, float amount) {
  Macro& m = b.macros[macro];
  m.targets[m.targetCount].param = num(id);
  m.targets[m.targetCount].amount = amount;
  ++m.targetCount;
}

static void load(int slot, const PatchBlob& blob) {
  std::memcpy(llm_patch_buffer(slot), &blob, sizeof(blob));
  CHECK(llm_load_patch(slot) == 0);
}

// Loads A and B into a fresh core, engages, moves to `p` and lets the smoothing finish.
static void engageAt(const PatchBlob& a, const PatchBlob& b, float p) {
  llm_init(kSr);
  load(0, a);
  load(1, b);
  CHECK(llm_morph_engage() == 0);
  llm_morph_position(p);
  run(0.05f);
}

static PatchBlob defaults() {
  PatchBlob b;
  setDefaults(b);
  return b;
}

static PatchBlob captured() {
  PatchBlob out;
  std::memcpy(&out, llm_capture_buffer(), sizeof(out));
  return out;
}

static void testEngageNeedsB() {
  llm_init(kSr);
  CHECK(llm_morph_engage() == -1);
  CHECK(llm_morph_engaged() == 0);
  CHECK(llm_capture() == -1);
  PatchBlob a = defaults();
  load(1, a);
  CHECK(llm_morph_engage() == 0);
  CHECK(llm_morph_engaged() == 1);
  llm_morph_leave();
  CHECK(llm_morph_engaged() == 0);
}

static void testEndsAreTheTwoPatches() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "filter.cutoff", 200.0f);
  setReal(b, "filter.cutoff", 5000.0f);
  setReal(b, "oscA.table", 5.0f);
  engageAt(a, b, 0.0f);
  CHECK_NEAR(eff("filter.cutoff"), 200.0, 1e-5);
  CHECK(eff("oscA.table") == 0.0f);
  engageAt(a, b, 1.0f);
  CHECK_NEAR(eff("filter.cutoff"), 5000.0, 1e-5);
  CHECK(eff("oscA.table") == 5.0f);
}

static void testFloatsBlendInNormalizedSpace() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "filter.cutoff", 200.0f);  // log curve
  setReal(b, "filter.cutoff", 5000.0f);
  setReal(a, "oscA.level", 20.0f);  // lin curve
  setReal(b, "oscA.level", 100.0f);
  engageAt(a, b, 0.5f);
  CHECK_NEAR(eff("filter.cutoff"), std::sqrt(200.0 * 5000.0), 1e-4);  // equal ratio per step: the geometric mean
  CHECK_NEAR(eff("oscA.level"), 60.0, 1e-5);
  engageAt(a, b, 0.25f);
  CHECK_NEAR(eff("oscA.level"), 40.0, 1e-5);
}

static void testDiscreteSettingsSwitchAtHalfWithHysteresis() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "oscA.table", 0.0f);
  setReal(b, "oscA.table", 5.0f);
  setReal(a, "filter.slope", 0.0f);
  setReal(b, "filter.slope", 1.0f);
  engageAt(a, b, 0.4f);
  CHECK(eff("oscA.table") == 0.0f);
  CHECK(llm_morph_side() == 0);
  llm_morph_position(0.6f);
  run(0.05f);
  CHECK(eff("oscA.table") == 5.0f);
  CHECK(eff("filter.slope") == 1.0f);
  CHECK(llm_morph_side() == 1);
  llm_morph_position(0.495f);  // inside the band: B is kept on the way back
  run(0.05f);
  CHECK(llm_morph_side() == 1);
  llm_morph_position(0.4f);
  run(0.05f);
  CHECK(llm_morph_side() == 0);
  CHECK(eff("oscA.table") == 0.0f);
}

static void testDifferingRoutingsFadeThroughZero() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "mod[0].source", static_cast<float>(ModSource::lfo1));
  setReal(a, "mod[0].destination", static_cast<float>(ModDestination::filter_cutoff));
  setReal(a, "mod[0].amount", 40.0f);
  setReal(b, "mod[0].source", static_cast<float>(ModSource::lfo2));
  setReal(b, "mod[0].destination", static_cast<float>(ModDestination::pan));
  setReal(b, "mod[0].amount", 60.0f);
  // the same routing on both sides: the amounts blend linearly
  setReal(a, "mod[1].source", static_cast<float>(ModSource::velocity));
  setReal(a, "mod[1].destination", static_cast<float>(ModDestination::amp));
  setReal(a, "mod[1].amount", 10.0f);
  setReal(b, "mod[1].source", static_cast<float>(ModSource::velocity));
  setReal(b, "mod[1].destination", static_cast<float>(ModDestination::amp));
  setReal(b, "mod[1].amount", 50.0f);
  engageAt(a, b, 0.25f);
  CHECK(eff("mod[0].source") == static_cast<float>(ModSource::lfo1));
  CHECK_NEAR(eff("mod[0].amount"), 20.0, 1e-4);
  CHECK_NEAR(eff("mod[1].amount"), 20.0, 1e-4);
  engageAt(a, b, 0.5f);
  CHECK_NEAR(eff("mod[0].amount"), 0.0, 1e-4);
  engageAt(a, b, 0.75f);
  CHECK(eff("mod[0].source") == static_cast<float>(ModSource::lfo2));
  CHECK(eff("mod[0].destination") == static_cast<float>(ModDestination::pan));
  CHECK_NEAR(eff("mod[0].amount"), 30.0, 1e-4);
  CHECK_NEAR(eff("mod[1].amount"), 40.0, 1e-4);
}

static void testMacrosAreEvaluatedPerSideWithOneSharedPosition() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "fx.reverb.mix", 20.0f);
  setReal(b, "fx.reverb.mix", 40.0f);
  addTarget(a, 0, "fx.reverb.mix", 50.0f);  // only A's Macro 1 reaches the reverb
  a.macros[0].value = 1.0f;
  b.macros[0].value = 0.0f;
  engageAt(a, b, 0.5f);
  // A's effective value is 70 and B's is 40 (B has no target): blended 55
  CHECK_NEAR(eff("fx.reverb.mix"), 55.0, 1e-4);
  llm_set_macro(0, 0.0f);  // one position moves both sides
  run(0.05f);
  CHECK_NEAR(eff("fx.reverb.mix"), 30.0, 1e-4);
}

static void testPositionIsSmoothed() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "oscA.level", 0.0f);
  setReal(b, "oscA.level", 100.0f);
  engageAt(a, b, 0.0f);
  llm_morph_position(1.0f);
  static float l[128], r[128];
  llm_process(l, r, 128);  // a few control ticks only
  const float mid = eff("oscA.level");
  CHECK(mid > 0.0f && mid < 100.0f);
  run(0.05f);
  CHECK_NEAR(eff("oscA.level"), 100.0, 1e-5);
}

static void testPositionNowHasNoGlide() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "oscA.level", 0.0f);
  setReal(b, "oscA.level", 100.0f);
  engageAt(a, b, 0.0f);
  llm_morph_position_now(0.5f);
  CHECK_NEAR(eff("oscA.level"), 50.0, 1e-5);  // before any audio is rendered
}

static void testPositionIsIgnoredWhileNotEngaged() {
  llm_init(kSr);
  PatchBlob a = defaults();
  setReal(a, "oscA.level", 30.0f);
  load(0, a);
  llm_morph_position(1.0f);
  run(0.05f);
  CHECK_NEAR(eff("oscA.level"), 30.0, 1e-5);
  load(1, defaults());
  CHECK(llm_morph_engage() == 0);
  run(0.05f);
  CHECK(llm_morph_side() == 0);  // engaging starts at position 0 whatever was sent before
  CHECK_NEAR(eff("oscA.level"), 30.0, 1e-5);
}

static void testTempoBlendsAndOverridesWin() {
  PatchBlob a = defaults(), b = defaults();
  a.tempo = 100.0f;
  b.tempo = 140.0f;
  engageAt(a, b, 0.5f);
  CHECK_NEAR(llm_current_tempo(), 120.0, 1e-5);
  llm_set_tempo_override(90.0f);
  CHECK_NEAR(llm_current_tempo(), 90.0, 1e-5);
  llm_set_tempo_override(0.0f);
  llm_set_clock(150.0f, 0.0, 0);
  CHECK_NEAR(llm_current_tempo(), 150.0, 1e-5);
  llm_use_internal_clock();
  CHECK_NEAR(llm_current_tempo(), 120.0, 1e-5);
}

static void testLeaveReturnsToA() {
  PatchBlob a = defaults(), b = defaults();
  a.tempo = 100.0f;
  b.tempo = 140.0f;
  setReal(a, "oscA.table", 2.0f);
  setReal(b, "oscA.table", 7.0f);
  engageAt(a, b, 1.0f);
  CHECK(eff("oscA.table") == 7.0f);
  llm_morph_leave();
  run(0.05f);
  CHECK(eff("oscA.table") == 2.0f);
  CHECK_NEAR(llm_current_tempo(), 100.0, 1e-5);
}

// The 1/1000 sweep: no float jumps, discrete settings and the Pattern switch only at 0.5, routings fade through zero.
static void testSweepInThousandSteps() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "filter.cutoff", 200.0f);
  setReal(b, "filter.cutoff", 8000.0f);
  setReal(a, "oscA.level", 10.0f);
  setReal(b, "oscA.level", 90.0f);
  setReal(a, "oscA.table", 1.0f);
  setReal(b, "oscA.table", 9.0f);
  setReal(a, "voice.mode", 0.0f);
  setReal(b, "voice.mode", 1.0f);
  setReal(a, "mod[0].source", static_cast<float>(ModSource::lfo1));
  setReal(a, "mod[0].destination", static_cast<float>(ModDestination::filter_cutoff));
  setReal(a, "mod[0].amount", 80.0f);
  setReal(b, "mod[0].source", static_cast<float>(ModSource::lfo2));
  setReal(b, "mod[0].destination", static_cast<float>(ModDestination::pan));
  setReal(b, "mod[0].amount", -80.0f);
  a.pattern.mode = static_cast<int32_t>(PatternMode::arp);
  b.pattern.mode = static_cast<int32_t>(PatternMode::drone);
  a.tempo = 80.0f;
  b.tempo = 160.0f;
  engageAt(a, b, 0.0f);

  float lastCutoff = norm("filter.cutoff"), lastLevel = norm("oscA.level");
  float lastTable = eff("oscA.table"), lastMode = eff("voice.mode"), lastSource = eff("mod[0].source");
  float lastAmount = eff("mod[0].amount"), lastTempo = llm_current_tempo();
  CHECK(llm_capture() == 0);
  int lastPattern = captured().pattern.mode;
  int tableSwitches = 0, modeSwitches = 0, sourceSwitches = 0, patternSwitches = 0;
  for (int i = 1; i <= 1000; ++i) {
    const float p = static_cast<float>(i) / 1000.0f;
    llm_morph_position(p);
    run(0.03f);
    // the largest per-step change of a float is its whole distance / 1000 (A to B in normalized space), plus rounding
    CHECK(std::fabs(norm("filter.cutoff") - lastCutoff) <= (realToNormalized(*find("filter.cutoff"), 8000.0f) - realToNormalized(*find("filter.cutoff"), 200.0f)) / 1000.0f + 1e-4f);
    CHECK(std::fabs(norm("oscA.level") - lastLevel) <= 0.8f / 1000.0f + 1e-4f);
    CHECK(std::fabs(llm_current_tempo() - lastTempo) <= 80.0f / 1000.0f + 1e-3f);
    CHECK(std::fabs(eff("mod[0].amount") - lastAmount) <= 0.16f + 1e-3f || eff("mod[0].source") != lastSource);
    if (eff("oscA.table") != lastTable) {
      ++tableSwitches;
      CHECK(p > 0.5f && p <= 0.5011f);
    }
    if (eff("voice.mode") != lastMode) ++modeSwitches;
    if (eff("mod[0].source") != lastSource) {
      ++sourceSwitches;
      CHECK(p > 0.5f && p <= 0.5011f);
      CHECK(std::fabs(eff("mod[0].amount")) <= 0.2f);  // fading through zero: both sides of the switch are near silent
      CHECK(std::fabs(lastAmount) <= 0.2f);
    }
    CHECK(llm_capture() == 0);
    const int pattern = captured().pattern.mode;
    if (pattern != lastPattern) {
      ++patternSwitches;
      CHECK(p > 0.5f && p <= 0.5011f);
    }
    lastCutoff = norm("filter.cutoff");
    lastLevel = norm("oscA.level");
    lastTable = eff("oscA.table");
    lastMode = eff("voice.mode");
    lastSource = eff("mod[0].source");
    lastAmount = eff("mod[0].amount");
    lastTempo = llm_current_tempo();
    lastPattern = pattern;
  }
  CHECK(tableSwitches == 1);
  CHECK(modeSwitches == 1);
  CHECK(sourceSwitches == 1);
  CHECK(patternSwitches == 1);
  CHECK(eff("oscA.table") == 9.0f);
}

// The Capture rules: the dominant side's discrete settings and Pattern, interpolated floats, the union of Macro targets with
// interpolated amounts, the live position as the Macro value, at most 8 targets per slot (the largest kept, and reported).
static void testCaptureRules() {
  PatchBlob a = defaults(), b = defaults();
  setReal(a, "filter.cutoff", 200.0f);
  setReal(b, "filter.cutoff", 5000.0f);
  setReal(a, "oscA.table", 3.0f);
  setReal(b, "oscA.table", 8.0f);
  setReal(a, "mod[0].source", static_cast<float>(ModSource::lfo1));
  setReal(a, "mod[0].destination", static_cast<float>(ModDestination::filter_cutoff));
  setReal(a, "mod[0].amount", 40.0f);
  a.tempo = 100.0f;
  b.tempo = 140.0f;
  a.pattern.mode = static_cast<int32_t>(PatternMode::arp);
  b.pattern.mode = static_cast<int32_t>(PatternMode::sequence);
  addTarget(a, 0, "fx.reverb.mix", 60.0f);
  addTarget(a, 0, "oscA.level", 20.0f);
  addTarget(b, 0, "oscA.level", -40.0f);
  addTarget(b, 0, "noise.level", 80.0f);
  engageAt(a, b, 0.25f);
  llm_set_macro(0, 0.5f);
  run(0.05f);
  CHECK(llm_capture() == 0);
  PatchBlob c = captured();
  CHECK(c.schemaVersion == kSchemaVersion);
  CHECK_NEAR(c.engine.filter_cutoff, 200.0 * std::pow(25.0, 0.25), 1e-4);
  CHECK(c.engine.oscA_table == 3);  // A dominates at 0.25
  CHECK(c.pattern.mode == static_cast<int32_t>(PatternMode::arp));
  CHECK(c.engine.mod0_source == static_cast<int32_t>(ModSource::lfo1));
  CHECK_NEAR(c.engine.mod0_amount, 40.0 * 0.5, 1e-4);  // fading through zero: 40 * (1 - 2 * 0.25)
  CHECK_NEAR(c.tempo, 110.0, 1e-4);
  CHECK_NEAR(c.macros[0].value, 0.5, 1e-6);  // the live position
  CHECK(c.macros[0].targetCount == 3);       // reverb.mix, oscA.level (both sides), noise.level (B only)
  auto amountOf = [&](const Macro& m, const char* id) {
    for (int i = 0; i < m.targetCount; ++i)
      if (m.targets[i].param == num(id)) return m.targets[i].amount;
    return -1000.0f;
  };
  CHECK_NEAR(amountOf(c.macros[0], "fx.reverb.mix"), 45.0, 1e-4);   // missing on B counts as 0
  CHECK_NEAR(amountOf(c.macros[0], "oscA.level"), 20.0 * 0.75 - 40.0 * 0.25, 1e-4);
  CHECK_NEAR(amountOf(c.macros[0], "noise.level"), 20.0, 1e-4);
  CHECK(c.macros[1].targetCount == 0);
  for (int i = 0; i < kMacroCount; ++i) CHECK(llm_capture_dropped(i) == 0);

  engageAt(a, b, 0.75f);
  CHECK(llm_capture() == 0);
  c = captured();
  CHECK(c.engine.oscA_table == 8);
  CHECK(c.pattern.mode == static_cast<int32_t>(PatternMode::sequence));
}

static void testCaptureKeepsTheEightLargestTargetsAndReports() {
  PatchBlob a = defaults(), b = defaults();
  const char* ids[] = {"oscA.level", "oscB.level", "noise.level", "fx.reverb.mix", "fx.chorus.mix", "fx.delay.mix", "fx.drive.mix", "filter.cutoff"};
  const char* more[] = {"filter.resonance", "filter.morph", "voice.level"};
  for (int i = 0; i < 8; ++i) addTarget(a, 1, ids[i], 10.0f + static_cast<float>(i));  // 10..17
  for (int i = 0; i < 3; ++i) addTarget(b, 1, more[i], 50.0f - static_cast<float>(i) * 10.0f);  // 50, 40, 30
  engageAt(a, b, 0.5f);  // A's amounts halve (5..8.5), B's are 25, 20, 15: eleven targets, eight fit
  CHECK(llm_capture() == 3);
  CHECK(llm_capture_dropped(1) == 3);
  CHECK(llm_capture_dropped(0) == 0);
  const Macro m = captured().macros[1];
  CHECK(m.targetCount == 8);
  bool has[11] = {};
  for (int i = 0; i < m.targetCount; ++i) {
    for (int k = 0; k < 8; ++k) has[k] |= m.targets[i].param == num(ids[k]);
    for (int k = 0; k < 3; ++k) has[8 + k] |= m.targets[i].param == num(more[k]);
  }
  CHECK(!has[0] && !has[1] && !has[2]);  // the three smallest are the ones dropped
  CHECK(has[3] && has[4] && has[5] && has[6] && has[7] && has[8] && has[9] && has[10]);

  engageAt(a, b, 1.0f);  // A's targets have amount 0 here and are simply not part of the result
  CHECK(llm_capture() == 0);
  CHECK(captured().macros[1].targetCount == 3);
}

int main() {
  testEngageNeedsB();
  testEndsAreTheTwoPatches();
  testFloatsBlendInNormalizedSpace();
  testDiscreteSettingsSwitchAtHalfWithHysteresis();
  testDifferingRoutingsFadeThroughZero();
  testMacrosAreEvaluatedPerSideWithOneSharedPosition();
  testPositionIsSmoothed();
  testPositionNowHasNoGlide();
  testPositionIsIgnoredWhileNotEngaged();
  testTempoBlendsAndOverridesWin();
  testLeaveReturnsToA();
  testSweepInThousandSteps();
  testCaptureRules();
  testCaptureKeepsTheEightLargestTargetsAndReports();
  return finish();
}
