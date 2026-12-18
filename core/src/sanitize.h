// Defensive clamping of every value that enters the core through the C ABI (on hardware there is no TS
// validation layer in front of it). Works from the generated parameter table, so it follows the schema.
#pragma once
#include <cstdint>
#include <cstring>

#include "patch_schema.h"

namespace llmsynth {

// A float in [min, max]; NaN falls back to `fallback`, infinities clamp.
inline float clampFloat(float v, float lo, float hi, float fallback) {
  if (v != v) return fallback;
  return v < lo ? lo : (v > hi ? hi : v);
}

inline int32_t clampInt(int32_t v, int32_t lo, int32_t hi) { return v < lo ? lo : (v > hi ? hi : v); }

// Rounds to the nearest integer (halves up) for values already within a sane range.
inline float roundHalfUp(float v) { return static_cast<float>(static_cast<int32_t>(v + (v < 0.0f ? -0.5f : 0.5f))); }

// Clamps a real-unit value for a parameter: floats to the range, ints/enums/bools rounded then clamped.
inline float clampToParam(const schema::ParamInfo& p, float v) {
  float c = clampFloat(v, p.min, p.max, p.defaultValue);
  if (p.type != schema::ParamType::Float) c = roundHalfUp(c);
  return c;
}

// Writes a clamped value into a PatchBlob at the parameter's byte offset.
inline void storeParam(schema::PatchBlob& blob, const schema::ParamInfo& p, float v) {
  unsigned char* base = reinterpret_cast<unsigned char*>(&blob);
  const float c = clampToParam(p, v);
  if (p.type == schema::ParamType::Float) {
    std::memcpy(base + p.offset, &c, sizeof(float));
  } else {
    const int32_t i = static_cast<int32_t>(c);
    std::memcpy(base + p.offset, &i, sizeof(int32_t));
  }
}

inline float loadParam(const schema::PatchBlob& blob, const schema::ParamInfo& p) {
  const unsigned char* base = reinterpret_cast<const unsigned char*>(&blob);
  if (p.type == schema::ParamType::Float) {
    float f;
    std::memcpy(&f, base + p.offset, sizeof(float));
    return f;
  }
  int32_t i;
  std::memcpy(&i, base + p.offset, sizeof(int32_t));
  return static_cast<float>(i);
}

// Clamps every field of a blob received from the host, from the ranges the schema generates.
// The schemaVersion is checked by the caller.
inline void sanitizeBlob(schema::PatchBlob& blob) {
  using namespace schema;
  for (const ParamInfo& p : kParams) storeParam(blob, p, loadParam(blob, p));
  for (const ParamInfo& p : kExtraFields) {
    if (std::strncmp(p.id, "steps[k].", 9) == 0) {
      // The table holds the step fields at step 0; every step has the same fields at a fixed stride.
      for (int k = 0; k < kStepCapacity; ++k) {
        ParamInfo at = p;
        at.offset = p.offset + k * static_cast<int32_t>(sizeof(PatternStep));
        storeParam(blob, at, loadParam(blob, at));
      }
    } else {
      storeParam(blob, p, loadParam(blob, p));
    }
  }
  for (Macro& m : blob.macros) {
    m.value = clampFloat(m.value, kMacroValueMin, kMacroValueMax, kMacroValueMin);
    m.targetCount = clampInt(m.targetCount, 0, kMacroTargetCapacity);
    for (MacroTarget& t : m.targets) {
      // A Macro target names a float parameter, or nothing.
      const bool valid = t.param >= 0 && t.param < kParamCount && kParams[t.param].type == ParamType::Float;
      if (!valid) t.param = kNoParam;
      t.amount = clampFloat(t.amount, kMacroAmountMin, kMacroAmountMax, 0.0f);
    }
  }
  Pattern& pt = blob.pattern;
  pt.mode = clampInt(pt.mode, 0, kPatternModeCount - 1);
  pt.order = clampInt(pt.order, 0, kPatternOrderCount - 1);
  pt.division = clampInt(pt.division, 0, kPatternDivisionCount - 1);
  pt.chordLength = clampInt(pt.chordLength, 1, kChordCapacity);
  for (int32_t& c : pt.chord) c = clampInt(c, kChordItemMin, kChordItemMax);
  pt.stepCount = clampInt(pt.stepCount, 1, kStepCapacity);
}

}  // namespace llmsynth
