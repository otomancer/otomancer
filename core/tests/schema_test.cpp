// Native checks of the generated Patch schema header (schema/ generates patch_schema.h at build time).
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <type_traits>

#include "check.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static const ParamInfo* findParam(const char* id) {
  for (const ParamInfo& p : kParams)
    if (std::strcmp(p.id, id) == 0) return &p;
  for (const ParamInfo& p : kExtraFields)
    if (std::strcmp(p.id, id) == 0) return &p;
  return nullptr;
}

static void testShape() {
  CHECK(kSchemaVersion == 1);
  CHECK(kParamCount == 83);
  CHECK(sizeof(PatchBlob) == 940);
  CHECK(kPatchBlobSize == 940);
  CHECK(std::is_standard_layout_v<PatchBlob>);
  CHECK(std::is_trivially_copyable_v<PatchBlob>);
  CHECK(kMacroCount == 4);
  CHECK(kMacroTargetCapacity == 8);
  CHECK(kChordCapacity == 6);
  CHECK(kStepCapacity == 16);
  CHECK(offsetof(PatchBlob, schemaVersion) == 0);
  CHECK(offsetof(PatchBlob, macros) == 340);
  CHECK(offsetof(PatchBlob, pattern) == 628);
}

static void testParamTable() {
  const ParamInfo* cutoff = findParam("filter.cutoff");
  CHECK(cutoff != nullptr);
  if (cutoff) {
    CHECK(cutoff->type == ParamType::Float);
    CHECK(cutoff->curve == Curve::Log);
    CHECK(cutoff->min == 20.0f && cutoff->max == 20000.0f && cutoff->defaultValue == 12000.0f);
    CHECK(static_cast<int>(ParamId::filter_cutoff) == cutoff->num);
  }
  const ParamInfo* mode = findParam("voice.mode");
  CHECK(mode && mode->type == ParamType::Enum && mode->enumCount == 3 && mode->num == 0);
  const ParamInfo* last = findParam("fx.tone.tilt");
  CHECK(last && last->num == 82);
  CHECK(findParam("mod[5].amount") != nullptr);
  CHECK(findParam("tempo") != nullptr);
  CHECK(findParam("steps[k].gate") != nullptr);
  for (int i = 0; i < kParamCount; ++i) CHECK(kParams[i].num == i);
}

static void testDefaults() {
  PatchBlob p;
  setDefaults(p);
  CHECK(p.schemaVersion == 1);
  CHECK(p.tempo == 120.0f);
  CHECK(p.engine.filter_cutoff == 12000.0f);
  CHECK(p.engine.voice_mode == static_cast<int32_t>(VoiceMode::poly));
  CHECK(p.engine.fx_delay_pingPong == 1);
  CHECK(p.engine.lfo2_division == static_cast<int32_t>(Division::d_4_1));
  CHECK(p.engine.mod0_source == static_cast<int32_t>(ModSource::none));
  CHECK(p.macros[2].targetCount == 0 && p.macros[2].targets[7].param == -1);
  CHECK(p.pattern.mode == static_cast<int32_t>(PatternMode::off));
  CHECK(p.pattern.chordLength == 1 && p.pattern.chord[0] == 0);
  CHECK(p.pattern.stepCount == 1 && p.pattern.steps[0].velocity == 100.0f);
}

static void testEnumIndices() {
  CHECK(static_cast<int>(Division::d_1_32) == 0);
  CHECK(static_cast<int>(Division::d_8_1) == 14);
  CHECK(static_cast<int>(Wavetable::spectral_swell) == 31);
  CHECK(static_cast<int>(ModDestination::lfo1_rate) == 14);
  CHECK(kDivisionNames[2][0] == '1' && std::strcmp(kDivisionNames[3], "1/16D") == 0);
}

int main() {
  testShape();
  testParamTable();
  testDefaults();
  testEnumIndices();
  return finish();
}
