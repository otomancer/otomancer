#include "engine.h"

#include <cmath>
#include <cstring>

#include "blob_load.h"
#include "hash.h"
#include "sanitize.h"
#include "wavetables.h"

namespace llmsynth {

namespace {

using schema::ParamInfo;

// The range of a tempo the core accepts from a host or the user's override; the Patch's own `tempo` is 40..240.
constexpr float kMinTempo = 1.0f;
constexpr float kMaxTempo = 999.0f;
constexpr float kStealFadeSeconds = 0.003f;  // 2-5 ms fade when a voice is stolen
constexpr float kMorphHysteresis = 0.01f;    // B is kept on the way back down to 0.49
constexpr float kSilence = 1e-4f;            // release ends here (-80 dB)
constexpr float kAttackTarget = 1.3f;        // attack is an RC rise towards 1.3, stopping at 1
constexpr float kAttackShape = 1.4663371f;   // ln(1.3 / (1.3 - 1)): the RC time constants needed to reach 1

float dbToLinear(float db) { return std::pow(10.0f, db / 20.0f); }

// Envelope time conventions (docs/patch-schema.md):
//  - attack: an RC rise towards 1.3 that stops at 1; `attack` is the time to reach 1.
//  - decay: an exponential fall from 1 towards the sustain level that has closed all but 0.1 % (-60 dB) of the
//    distance after `decay` ms, where the stage ends and sustain is held: "time to fall to sustain".
//  - release: an exponential fall by 60 dB (to silence) in `release` ms.
// Drift is white noise through two one-pole low-passes at this corner frequency (Hz): a slow, smooth wander.
constexpr float kDriftRate = 0.15f;

constexpr float kSettle = 1e-3f;  // the fraction of a distance left when a timed fall counts as complete

// Per-sample factor that shrinks a distance to kSettle of itself in `ms` milliseconds.
float fallFactor(float ms, float sampleRate) { return std::pow(kSettle, 1.0f / (ms * 0.001f * sampleRate)); }

// Cubic (Catmull-Rom) interpolation between y1 and y2 at fraction x: the images of linear interpolation would sit
// only about 40 dB below the signal for the top harmonic of a mip level (8 samples per cycle).
float cubic(float y0, float y1, float y2, float y3, float x) {
  const float c1 = 0.5f * (y2 - y0);
  const float c2 = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
  const float c3 = 0.5f * (y3 - y0) + 1.5f * (y1 - y2);
  return ((c3 * x + c2) * x + c1) * x + y1;
}

float readFrame(const float* t, int mask, int i, float x) {
  return cubic(t[(i - 1) & mask], t[i], t[(i + 1) & mask], t[(i + 2) & mask], x);
}

// One oscillator sample: cubic interpolation inside a frame, linear between the two neighbouring frames.
float readOsc(const Voice::Osc& o, int table, float phase) {
  const int len = mipLength(o.mip);
  const int mask = len - 1;
  const float pos = phase * static_cast<float>(len);
  const int i = static_cast<int>(pos) & mask;
  const float fx = pos - std::floor(pos);
  const float maxFrame = static_cast<float>(kTableFrames - 1);
  const float fr = o.frame < 0.0f ? 0.0f : (o.frame > maxFrame ? maxFrame : o.frame);
  const int f0 = static_cast<int>(fr);
  const float ff = fr - static_cast<float>(f0);
  const float sa = readFrame(tableFrame(table, o.mip, f0), mask, i, fx);
  if (ff == 0.0f) return sa;
  const float sb = readFrame(tableFrame(table, o.mip, f0 + 1), mask, i, fx);
  return sa + (sb - sa) * ff;
}

// Uniform white noise in [-1, 1) from a xorshift32 generator: integer arithmetic only, identical on every target.
float nextWhite(uint32_t& state) {
  state ^= state << 13;
  state ^= state >> 17;
  state ^= state << 5;
  return static_cast<float>(static_cast<int32_t>(state)) * (1.0f / 2147483648.0f);
}

// noise.color -100..+100 % tilts white noise (0 %) darker with a low-pass (down to 80 Hz) or thinner with a
// high-pass (up to 12 kHz); 0 % is unfiltered; the gain compensation keeps the RMS level constant.
void noiseColour(Voice& v, float colorPercent, float sampleRate) {
  const float c = colorPercent * 0.01f;
  const float m = c < 0.0f ? -c : c;
  const float cutoff = c < 0.0f ? 40000.0f * std::pow(0.002f, m) : 20.0f * std::pow(600.0f, m);
  const float a = (c == 0.0f) ? 1.0f : 1.0f - std::exp(-6.2831853f * cutoff / sampleRate);  // 0 %: white, unfiltered
  v.noiseCoef = a;
  v.noiseHighPass = c > 0.0f;
  // Variance of a one-pole low-pass of unit white noise is a / (2 - a); of the high-pass 1 - 2a + a / (2 - a).
  const float lowVariance = a / (2.0f - a);
  const float variance = v.noiseHighPass ? 1.0f - 2.0f * a + lowVariance : lowVariance;
  v.noiseComp = 1.0f / std::sqrt(variance > 1e-6f ? variance : 1e-6f);
}

// Moves `value` towards `target`: instantly on a snap, otherwise linearly over the next control interval.
void approach(float& value, float& step, float target, bool snap) {
  if (snap) {
    value = target;
    step = 0.0f;
  } else {
    step = (target - value) / static_cast<float>(kControlInterval);
  }
}

// Tunes an oscillator: the phase increment moves linearly to its target over the control interval (so that vibrato
// and glides are not stepped), the mip level follows the target.
void tuneOsc(Voice::Osc& o, float note, int octave, int semitone, float fineCents, float driftCents, float modCents, float sampleRate, bool snap) {
  const float semis = note - 69.0f + 12.0f * static_cast<float>(octave) + static_cast<float>(semitone) + (fineCents + driftCents + modCents) * 0.01f;
  const float freq = 440.0f * std::exp2(semis / 12.0f);
  float inc = freq / sampleRate;
  if (inc > 0.5f) inc = 0.5f;
  approach(o.inc, o.incStep, inc, snap);
  o.mip = mipForFrequency(freq, sampleRate);
}

float clamp01(float x) { return x < 0.0f ? 0.0f : (x > 1.0f ? 1.0f : x); }

// The modulation slots of a Patch, with the full scales of docs/patch-schema.md (`mod`, destination table).
constexpr int kSlots = 6;
constexpr float kPitchScaleSemitones = 24.0f;
constexpr float kCutoffScaleOctaves = 8.0f;
constexpr float kLfoRateScaleOctaves = 4.0f;
constexpr float kMinLfoHz = 0.001f;
constexpr float kMaxLfoHz = 1000.0f;

// The speed of an LFO in Hz: free, or one cycle per division at the Patch tempo; modulated by `octaves`, kept to a sane range.
float lfoHz(bool sync, int division, float rate, float tempo, float octaves) {
  const float hz = (sync ? syncedLfoHz(division, tempo) : rate) * std::exp2(octaves);
  return hz < kMinLfoHz ? kMinLfoHz : (hz > kMaxLfoHz ? kMaxLfoHz : hz);
}

struct Slots {
  int source[kSlots];
  int destination[kSlots];
  float amount[kSlots];
};

Slots loadSlots(const schema::EngineParams& e) {
  return {{e.mod0_source, e.mod1_source, e.mod2_source, e.mod3_source, e.mod4_source, e.mod5_source},
          {e.mod0_destination, e.mod1_destination, e.mod2_destination, e.mod3_destination, e.mod4_destination, e.mod5_destination},
          {e.mod0_amount, e.mod1_amount, e.mod2_amount, e.mod3_amount, e.mod4_amount, e.mod5_amount}};
}

// The summed modulation of every slot that feeds `destination`: source value x amount, in units of the destination's full scale.
float modulationFor(const Slots& slots, const float* sources, schema::ModDestination destination) {
  float sum = 0.0f;
  for (int i = 0; i < kSlots; ++i)
    if (slots.destination[i] == static_cast<int>(destination) && slots.source[i] != 0) sum += sources[slots.source[i]] * slots.amount[i] * 0.01f;
  return sum;
}

// Advances an envelope by one sample.
void stepEnvelope(Envelope& e) {
  switch (e.stage) {
    case EnvStage::Attack:
      e.value += (kAttackTarget - e.value) * e.attackCoeff;
      if (e.value >= 1.0f) {
        e.value = 1.0f;
        e.stage = EnvStage::Decay;
      }
      break;
    case EnvStage::Decay:
      e.value = e.sustain + (e.value - e.sustain) * e.decayFactor;
      if (e.value - e.sustain <= kSettle * (1.0f - e.sustain)) {
        e.value = e.sustain;
        e.stage = EnvStage::Sustain;
      }
      break;
    case EnvStage::Sustain:
      e.value = e.sustain;
      break;
    case EnvStage::Release:
      e.value *= e.releaseFactor;
      if (e.value < kSilence) {
        e.value = 0.0f;
        e.stage = EnvStage::Idle;
      }
      break;
    case EnvStage::Idle:
      break;
  }
}

void setEnvelope(Envelope& e, float attackMs, float decayMs, float sustainPercent, float releaseMs, float sampleRate) {
  e.attackCoeff = 1.0f - std::exp(-kAttackShape / (attackMs * 0.001f * sampleRate));
  e.decayFactor = fallFactor(decayMs, sampleRate);
  e.releaseFactor = fallFactor(releaseMs, sampleRate);
  e.sustain = sustainPercent * 0.01f;
}

void startEnvelope(Envelope& e) { e.stage = EnvStage::Attack; }  // from the current value: no click on a retrigger

void releaseEnvelope(Envelope& e) {
  if (e.stage != EnvStage::Idle) e.stage = EnvStage::Release;
}

constexpr float kFirstStageK = 1.41421356f;  // 1 / Q with Q = 1 / sqrt 2: the first stage of the 24 dB slope
constexpr float kMinCutoff = 20.0f;
constexpr float kMaxCutoff = 20000.0f;

// One sample through a trapezoidal-integrator state-variable stage; returns the three responses.
struct SvfOut {
  float lp, bp, hp;
};
SvfOut svfTick(SvfStage& s, float in, float g, float k) {
  const float a1 = 1.0f / (1.0f + g * (g + k));
  const float a2 = g * a1;
  const float a3 = g * a2;
  const float v3 = in - s.ic2;
  const float v1 = a1 * s.ic1 + a2 * v3;
  const float v2 = s.ic2 + a2 * s.ic1 + a3 * v3;
  s.ic1 = 2.0f * v1 - s.ic1;
  s.ic2 = 2.0f * v2 - s.ic2;
  return {v2, v1, in - k * v1 - v2};
}

}  // namespace

void Engine::init(float sampleRate) {
  sampleRate_ = clampFloat(sampleRate, kMinSampleRate, kMaxSampleRate, 48000.0f);
  generateWavetables();
  fx_.init(sampleRate_);
  driftCoef_ = 1.0f - std::exp(-6.2831853f * kDriftRate * static_cast<float>(kControlInterval) / sampleRate_);
  // Variance of white noise (0.577 RMS) through two identical one-pole low-passes: k (1 + a^2) / (2 - k)^3, a = 1 - k.
  const float a = 1.0f - driftCoef_;
  driftScale_ = 0.5f / (0.57735027f * std::sqrt(driftCoef_ * (1.0f + a * a) / ((2.0f - driftCoef_) * (2.0f - driftCoef_) * (2.0f - driftCoef_))));
  player_.init(this);
  schema::setDefaults(patch_);
  schema::setDefaults(patchB_);
  hasB_ = false;
  morph_ = false;
  morphPosition_ = morphTarget_ = 0.0f;
  morphTicks_ = 0;
  side_ = 0;
  morphTempo_ = patch_.tempo;
  tempoOverride_ = 0.0f;
  externalClock_ = false;
  externalRunning_ = false;
  clockTempo_ = patch_.tempo;
  beat_ = 0.0f;
  sampleCount_ = 0;
  snapMacros();
  player_.setPattern(patch_.pattern);
  std::memset(staging_, 0, sizeof(staging_));
  for (Voice& v : voices_) v = Voice{};
  nextOrder_ = 1;
  noteCounter_ = 0;
  bend_ = 0.0f;
  wheel_ = 0.0f;
  lfoReset(lfo2_, 0.0f, 0x2F0B4A27U);
  lfo2Value_ = lfoValue(lfo2_, eff_.engine.lfo2_shape);
  lfo1Clock_ = 0.0f;
  lastNote_ = -1.0f;
  heldCount_ = 0;
  samplesToControl_ = 0;
}

void* Engine::patchBuffer(int slot) { return staging_[clampInt(slot, 0, 1)]; }

int Engine::loadPatch(int slot, int bytes) {
  const int s = clampInt(slot, 0, 1);
  schema::PatchBlob blob;
  if (!expandBlob(staging_[s], bytes, schema::kBlobSizes, schema::kSchemaVersion, blob)) return -1;
  sanitizeBlob(blob);
  std::memcpy(staging_[s], &blob, sizeof(blob));  // the host can read back what was accepted
  if (s == 0) {
    patch_ = blob;
    snapMacros();
    player_.setPattern(morph_ && side_ == 1 ? patchB_.pattern : patch_.pattern);
  } else {
    patchB_ = blob;
    hasB_ = true;
    if (morph_) refreshEffective();
  }
  return 0;
}

void Engine::setParam(int id, float value) {
  if (id < 0 || id >= schema::kParamCount) return;
  storeParam(patch_, schema::kParams[id], value);
  refreshEffective();
}

// The Patch's stored Macro positions take effect at once (a Patch load, and init).
void Engine::snapMacros() {
  for (int i = 0; i < schema::kMacroCount; ++i) macroPosition_[i] = macroTarget_[i] = patch_.macros[i].value;
  macroTicks_ = 0;
  refreshEffective();
}

void Engine::setMacro(int index, float value, bool immediate) {
  if (index < 0 || index >= schema::kMacroCount || value != value) return;
  macroTarget_[index] = clampFloat(value, schema::kMacroValueMin, schema::kMacroValueMax, 0.0f);
  patch_.macros[index].value = macroTarget_[index];
  patchB_.macros[index].value = macroTarget_[index];  // one position moves both sides
  if (immediate) {
    macroPosition_[index] = macroTarget_[index];
    refreshEffective();
    return;
  }
  macroTicks_ = kMacroSmoothTicks;  // every position still on its way is re-aimed over the full time
}

float Engine::effectiveParam(int id) const {
  if (id < 0 || id >= schema::kParamCount) return 0.0f;
  return loadParam(eff_, schema::kParams[id]);
}

// Macro positions and the Morph position move linearly onto their targets over kMacroSmoothTicks control intervals (about
// 20 ms). The effective values are recomputed only while one of them is moving.
void Engine::stepMotion() {
  bool moved = false;
  if (macroTicks_ > 0) {
    const float n = static_cast<float>(macroTicks_);
    for (int i = 0; i < schema::kMacroCount; ++i) macroPosition_[i] += (macroTarget_[i] - macroPosition_[i]) / n;
    if (--macroTicks_ == 0)
      for (int i = 0; i < schema::kMacroCount; ++i) macroPosition_[i] = macroTarget_[i];
    moved = true;
  }
  if (morphTicks_ > 0) {
    morphPosition_ += (morphTarget_ - morphPosition_) / static_cast<float>(morphTicks_);
    if (--morphTicks_ == 0) morphPosition_ = morphTarget_;
    moved = true;
  }
  if (moved) refreshEffective();
}

// The Engine parameters the voices read from one Patch: its base with every Macro's offset on top, in normalized space
// (docs/patch-schema.md, Macros). A parameter no Macro moves (not targeted, or every targeting Macro at rest) keeps its base bit for bit.
void Engine::applyMacros(const schema::PatchBlob& base, schema::PatchBlob& out) const {
  out = base;
  float offset[schema::kParamCount] = {};
  bool targeted[schema::kParamCount] = {};
  for (int i = 0; i < schema::kMacroCount; ++i) {
    const schema::Macro& m = base.macros[i];
    const int count = clampInt(m.targetCount, 0, schema::kMacroTargetCapacity);
    for (int j = 0; j < count; ++j) {
      const int id = m.targets[j].param;
      if (id < 0 || id >= schema::kParamCount || schema::kParams[id].type != schema::ParamType::Float) continue;
      offset[id] += m.targets[j].amount * 0.01f * macroPosition_[i];
      targeted[id] = true;
    }
  }
  for (int id = 0; id < schema::kParamCount; ++id) {
    if (!targeted[id] || offset[id] == 0.0f) continue;  // no offset (Macros at rest): the base stays bit for bit, so a Capture matches the live Morph
    const schema::ParamInfo& p = schema::kParams[id];
    const float x = clamp01(schema::realToNormalized(p, loadParam(base, p)) + offset[id]);
    storeParam(out, p, schema::normalizedToReal(p, x));
  }
}

namespace {

// `mod[i].source` and its neighbours sit at consecutive numeric ids; the id string tells which slot an amount belongs to.
int modSlotOf(const schema::ParamInfo& p) {
  const char* id = p.id;
  if (id[0] != 'm' || id[1] != 'o' || id[2] != 'd' || id[3] != '[') return -1;
  return id[4] - '0';
}
bool isModAmount(const schema::ParamInfo& p) { return modSlotOf(p) >= 0 && std::strcmp(p.id + 5, "].amount") == 0; }

const schema::ParamInfo& tempoInfo() {
  static const schema::ParamInfo* found = [] {
    for (const schema::ParamInfo& f : schema::kExtraFields)
      if (std::strcmp(f.id, "tempo") == 0) return &f;
    return &schema::kExtraFields[0];
  }();
  return *found;
}

// The Morph blend of two Patches at position p (docs/patch-schema.md, Morph): everything starts from the dominant side
// (so ints, enums, bools and the whole Pattern follow it); floats are then interpolated in normalized space, a modulation
// amount whose routing differs fades through zero instead, and the tempo blends.
void blendBlobs(schema::PatchBlob& out, const schema::PatchBlob& a, const schema::PatchBlob& b, float p, int side) {
  out = side == 0 ? a : b;
  for (const schema::ParamInfo& info : schema::kParams) {
    if (info.type != schema::ParamType::Float) continue;
    if (isModAmount(info)) {
      const schema::ParamInfo& srcInfo = schema::kParams[info.num - 2];  // a slot's source, destination and amount are consecutive
      const schema::ParamInfo& dstInfo = schema::kParams[info.num - 1];
      const bool same = loadParam(a, srcInfo) == loadParam(b, srcInfo) && loadParam(a, dstInfo) == loadParam(b, dstInfo);
      const float amountA = loadParam(a, info), amountB = loadParam(b, info);
      float amount;
      if (same) {
        amount = amountA + (amountB - amountA) * p;
      } else if (side == 0) {
        const float k = 1.0f - 2.0f * p;
        amount = amountA * (k > 0.0f ? k : 0.0f);
      } else {
        const float k = 2.0f * p - 1.0f;
        amount = amountB * (k > 0.0f ? k : 0.0f);
      }
      storeParam(out, info, amount);
      continue;
    }
    const float na = schema::realToNormalized(info, loadParam(a, info));
    const float nb = schema::realToNormalized(info, loadParam(b, info));
    storeParam(out, info, schema::normalizedToReal(info, clamp01(na + (nb - na) * p)));
  }
  const schema::ParamInfo& t = tempoInfo();
  const float ta = schema::realToNormalized(t, a.tempo), tb = schema::realToNormalized(t, b.tempo);
  out.tempo = schema::normalizedToReal(t, clamp01(ta + (tb - ta) * p));
}

}  // namespace

void Engine::updateSide() {
  int side = side_;
  if (side == 0 && morphPosition_ > 0.5f) side = 1;
  else if (side == 1 && morphPosition_ < 0.5f - kMorphHysteresis) side = 0;
  if (side == side_) return;
  side_ = side;
  player_.setPattern(sideBase().pattern);  // the Pattern switches as one unit; a running one reads it at its next step
}

void Engine::refreshEffective() {
  if (!morph_) {
    applyMacros(patch_, eff_);
    eff_.tempo = tempo();
    return;
  }
  updateSide();
  schema::PatchBlob a, b;
  applyMacros(patch_, a);
  applyMacros(patchB_, b);
  blendBlobs(eff_, a, b, morphPosition_, side_);
  morphTempo_ = eff_.tempo;
  eff_.tempo = tempo();
}

int Engine::morphEngage() {
  if (!hasB_) return -1;
  if (!morph_) {
    morph_ = true;
    morphPosition_ = morphTarget_ = 0.0f;
    morphTicks_ = 0;
    side_ = 0;
    for (int i = 0; i < schema::kMacroCount; ++i) patchB_.macros[i].value = macroTarget_[i];
  }
  refreshEffective();
  return 0;
}

void Engine::morphLeave() {
  if (!morph_) return;
  morph_ = false;
  morphTicks_ = 0;
  if (side_ != 0) {
    side_ = 0;
    player_.setPattern(patch_.pattern);
  }
  refreshEffective();
}

void Engine::morphPosition(float p, bool immediate) {
  if (!morph_ || p != p) return;
  morphTarget_ = clamp01(p);
  if (immediate) {
    morphPosition_ = morphTarget_;
    morphTicks_ = 0;
    refreshEffective();
  } else {
    morphTicks_ = kMacroSmoothTicks;
  }
}

// Capture: the blend of the two base Patches at the smoothed position, as an ordinary Patch. The Macros are rebuilt:
// per slot the union of both sides' targets with the amounts interpolated (a target missing on one side counts as 0),
// the live position as `value`, and at most 8 targets, keeping the largest by |amount|.
int Engine::capture() {
  if (!morph_) return -1;
  blendBlobs(capture_, patch_, patchB_, morphPosition_, side_);
  const float p = morphPosition_;
  int droppedTotal = 0;
  for (int i = 0; i < schema::kMacroCount; ++i) {
    struct Entry {
      int param;
      float amount;
    } list[2 * schema::kMacroTargetCapacity];
    int n = 0;
    auto validTarget = [](const schema::MacroTarget& t) {
      return t.param >= 0 && t.param < schema::kParamCount && schema::kParams[t.param].type == schema::ParamType::Float;
    };
    const schema::Macro& ma = patch_.macros[i];
    const schema::Macro& mb = patchB_.macros[i];
    for (int j = 0; j < clampInt(ma.targetCount, 0, schema::kMacroTargetCapacity); ++j) {
      if (!validTarget(ma.targets[j])) continue;
      bool dup = false;
      for (int k = 0; k < n; ++k) dup |= list[k].param == ma.targets[j].param;
      if (!dup) list[n++] = {ma.targets[j].param, ma.targets[j].amount * (1.0f - p)};
    }
    for (int j = 0; j < clampInt(mb.targetCount, 0, schema::kMacroTargetCapacity); ++j) {
      if (!validTarget(mb.targets[j])) continue;
      const float add = mb.targets[j].amount * p;
      bool found = false;
      for (int k = 0; k < n; ++k)
        if (list[k].param == mb.targets[j].param) {
          list[k].amount += add;
          found = true;
        }
      if (!found) list[n++] = {mb.targets[j].param, add};
    }
    int kept = 0;
    for (int k = 0; k < n; ++k)
      if (list[k].amount != 0.0f) list[kept++] = list[k];  // a target that contributes nothing is not part of the result
    n = kept;
    int dropped = 0;
    while (n > schema::kMacroTargetCapacity) {  // drop the smallest |amount|; the earlier one goes first on a tie
      int smallest = 0;
      for (int k = 1; k < n; ++k)
        if (std::fabs(list[k].amount) < std::fabs(list[smallest].amount)) smallest = k;
      for (int k = smallest; k + 1 < n; ++k) list[k] = list[k + 1];
      --n;
      ++dropped;
    }
    schema::Macro& out = capture_.macros[i];
    out.value = macroTarget_[i];
    out.targetCount = n;
    for (int k = 0; k < schema::kMacroTargetCapacity; ++k) {
      out.targets[k].param = k < n ? list[k].param : schema::kNoParam;
      out.targets[k].amount = k < n ? clampFloat(list[k].amount, schema::kMacroAmountMin, schema::kMacroAmountMax, 0.0f) : 0.0f;
    }
    dropped_[i] = dropped;
    droppedTotal += dropped;
  }
  sanitizeBlob(capture_);
  return droppedTotal;
}

int Engine::activeVoices() const {
  int n = 0;
  for (const Voice& v : voices_)
    if (v.amp.stage != EnvStage::Idle) ++n;
  return n;
}

void Engine::updateVoice(Voice& v, bool snap) {
  using schema::ModDestination;
  using schema::ModSource;
  const schema::EngineParams& e = eff_.engine;
  // Glide: linear in semitones, over the glide time.
  if (!snap && v.pitch != v.pitchTarget) {
    v.pitch += v.pitchStep;
    if ((v.pitchStep >= 0.0f && v.pitch >= v.pitchTarget) || (v.pitchStep < 0.0f && v.pitch <= v.pitchTarget)) v.pitch = v.pitchTarget;
  }
  const float note = v.pitch + bend_ * static_cast<float>(e.voice_bendRange);
  // Drift: white noise through two one-pole low-passes at kDriftRate (a smooth, slow curve), advanced once per
  // control interval and scaled so that its standard deviation is half of the range: it swings about +-voice.drift cents.
  if (!snap) {
    v.driftStage += driftCoef_ * (nextWhite(v.driftRng) - v.driftStage);
    v.drift += driftCoef_ * (v.driftStage - v.drift);
  }
  float wander = v.drift * driftScale_;
  wander = wander < -1.0f ? -1.0f : (wander > 1.0f ? 1.0f : wander);
  const float driftCents = wander * e.voice_drift;

  // Modulation sources of this voice, indexed by ModSource: unipolar 0..1 or bipolar -1..+1 as documented.
  float src[schema::kModSourceCount] = {};
  src[static_cast<int>(ModSource::amp_env)] = v.amp.value;
  src[static_cast<int>(ModSource::mod_env)] = v.mod.value;
  src[static_cast<int>(ModSource::lfo1)] = v.lfo1Value;  // the previous output, until LFO1 has been stepped below
  src[static_cast<int>(ModSource::lfo2)] = lfo2Value_;
  src[static_cast<int>(ModSource::drift)] = wander;
  src[static_cast<int>(ModSource::velocity)] = v.velocity;
  const float noteSource = (v.pitch - 60.0f) / 60.0f;  // C4 = 0, +-5 octaves = +-1; follows glide, not the bend
  src[static_cast<int>(ModSource::note)] = noteSource < -1.0f ? -1.0f : (noteSource > 1.0f ? 1.0f : noteSource);
  src[static_cast<int>(ModSource::mod_wheel)] = wheel_;
  src[static_cast<int>(ModSource::note_random)] = v.noteRandom;
  const Slots slots = loadSlots(e);

  // LFO1 (per voice): its own rate can be modulated, by every source but its own current output. Its fade-in scales the output.
  if (!snap) {
    const float hz = lfoHz(e.lfo1_sync != 0, e.lfo1_division, e.lfo1_rate, eff_.tempo, kLfoRateScaleOctaves * modulationFor(slots, src, ModDestination::lfo1_rate));
    const float step = static_cast<float>(kControlInterval) / sampleRate_;
    float inc = hz * step;
    inc = inc > 0.9f ? 0.9f : inc;
    lfoAdvance(v.lfo1, inc);
    v.lfoAge += step;
  }
  const float fade = e.lfo1_fadeIn > 0.0f ? clamp01(v.lfoAge * 1000.0f / e.lfo1_fadeIn) : 1.0f;
  v.lfo1Value = lfoValue(v.lfo1, e.lfo1_shape) * fade;
  src[static_cast<int>(ModSource::lfo1)] = v.lfo1Value;
  auto mod = [&](ModDestination d) { return modulationFor(slots, src, d); };

  const float tablePos = static_cast<float>(kTableFrames - 1);
  tuneOsc(v.a, note, e.oscA_octave, e.oscA_semitone, e.oscA_fine, driftCents, mod(ModDestination::osc_a_pitch) * kPitchScaleSemitones * 100.0f, sampleRate_, snap);
  tuneOsc(v.b, note, e.oscB_octave, e.oscB_semitone, e.oscB_fine, driftCents, mod(ModDestination::osc_b_pitch) * kPitchScaleSemitones * 100.0f, sampleRate_, snap);

  const float velocityGain = 1.0f - (e.ampEnv_velocity * 0.01f) * (1.0f - v.velocity);
  const float voiceGain = dbToLinear(e.voice_level) * velocityGain;
  approach(v.a.gain, v.a.gainStep, clamp01(e.oscA_level * 0.01f + mod(ModDestination::osc_a_level)) * voiceGain, snap);
  approach(v.b.gain, v.b.gainStep, clamp01(e.oscB_level * 0.01f + mod(ModDestination::osc_b_level)) * voiceGain, snap);
  approach(v.a.frame, v.a.frameStep, clamp01(e.oscA_position * 0.01f + mod(ModDestination::osc_a_position)) * tablePos, snap);
  approach(v.b.frame, v.b.frameStep, clamp01(e.oscB_position * 0.01f + mod(ModDestination::osc_b_position)) * tablePos, snap);
  // White noise has a fixed level per sample, so its density per Hz falls as 1 / sr; sqrt(sr / 48 kHz) keeps the
  // noise as loud at every rate (exactly 1 at 48 kHz, where the factory Patches are calibrated).
  const float noiseRateGain = std::sqrt(sampleRate_ / 48000.0f);
  approach(v.noiseGain, v.noiseGainStep, clamp01(e.noise_level * 0.01f + mod(ModDestination::noise_level)) * voiceGain * noiseRateGain, snap);
  noiseColour(v, e.noise_color, sampleRate_);
  // oscA.fm 100 % is a phase-modulation index of 2 pi rad: one cycle of A's phase per unit of B's output.
  approach(v.fm, v.fmStep, clamp01(e.oscA_fm * 0.01f + mod(ModDestination::fm)), snap);
  // The amp destination is a gain around unity (tremolo): +-100 % reaches silence and double.
  const float ampMod = 1.0f + mod(ModDestination::amp);
  approach(v.ampGain, v.ampGainStep, ampMod < 0.0f ? 0.0f : (ampMod > 2.0f ? 2.0f : ampMod), snap);

  // Filter: the cutoff is moved in octaves by keytrack (from C4), the Mod Env, velocity and the slots, then smoothed linearly.
  const float octaves = e.filter_keytrack * 0.01f * (v.pitch - 60.0f) / 12.0f + e.filter_envAmount * v.mod.value +
                        e.filter_velocity * v.velocity + kCutoffScaleOctaves * mod(ModDestination::filter_cutoff);
  float cutoff = e.filter_cutoff * std::exp2(octaves);
  const float maxCutoff = 0.45f * sampleRate_ < kMaxCutoff ? 0.45f * sampleRate_ : kMaxCutoff;
  cutoff = cutoff < kMinCutoff ? kMinCutoff : (cutoff > maxCutoff ? maxCutoff : cutoff);
  approach(v.g, v.gStep, std::tan(3.14159265f * cutoff / sampleRate_), snap);
  // Resonance 0..100 % maps exponentially to Q 0.5..25.
  const float resonance = clamp01(e.filter_resonance * 0.01f + mod(ModDestination::filter_resonance));
  approach(v.k, v.kStep, 2.0f * std::exp2(-resonance * 5.6438562f), snap);  // 1/Q, log2(50) = 5.64386
  // Morph: 0 low-pass, 50 band-pass, 100 high-pass, a crossfade between neighbours.
  const float m = clamp01(e.filter_morph * 0.01f + mod(ModDestination::filter_morph));
  const float low = m < 0.5f ? 1.0f - 2.0f * m : 0.0f;
  const float high = m > 0.5f ? 2.0f * m - 1.0f : 0.0f;
  approach(v.wLow, v.wLowStep, low, snap);
  approach(v.wHigh, v.wHighStep, high, snap);
  approach(v.wBand, v.wBandStep, 1.0f - low - high, snap);
  v.cascade = e.filter_slope == 1;

  setEnvelope(v.amp, e.ampEnv_attack, e.ampEnv_decay, e.ampEnv_sustain, e.ampEnv_release, sampleRate_);
  setEnvelope(v.mod, e.modEnv_attack, e.modEnv_decay, e.modEnv_sustain, e.modEnv_release, sampleRate_);

  // Pan: successive voices sit at different places, and the pan destination moves the voice by its value (+-1 is hard
  // left/right); equal power, centre at unity gain.
  float pan = v.panPosition * e.voice_panSpread * 0.01f + mod(ModDestination::pan);
  pan = pan < -1.0f ? -1.0f : (pan > 1.0f ? 1.0f : pan);
  const float angle = 0.78539816f * (1.0f + pan);
  approach(v.panL, v.panLStep, 1.41421356f * std::cos(angle), snap);
  approach(v.panR, v.panRStep, 1.41421356f * std::sin(angle), snap);
}

void Engine::glideTo(Voice& v, float note, float glideFrom) {
  const float glideMs = eff_.engine.voice_glide;
  v.pitchTarget = note;
  if (glideMs > 0.0f && glideFrom >= 0.0f && glideFrom != note) {
    const float ticks = std::floor(glideMs * 0.001f * sampleRate_ / static_cast<float>(kControlInterval) + 0.5f);
    v.pitch = glideFrom;
    v.pitchStep = (note - glideFrom) / (ticks < 1.0f ? 1.0f : ticks);
  } else {
    v.pitch = note;
    v.pitchStep = 0.0f;
  }
}

void Engine::startVoice(Voice& v, int note, float velocity, float glideFrom, bool mono) {
  v.note = note;
  v.velocity = velocity;
  v.mono = mono;
  v.order = nextOrder_++;
  v.rng = hash32(v.order * 2654435761U + 0x9E3779B9U) | 1U;
  v.driftRng = hash32(v.order * 2246822519U + 0x7F4A7C15U) | 1U;
  v.driftStage = v.drift = 0.5f * nextWhite(v.driftRng) / driftScale_;  // start inside the stationary range: voices differ at once
  v.panPosition = static_cast<float>((v.order * 2654435769U) >> 8) * (2.0f / 16777216.0f) - 1.0f;  // golden-ratio sequence
  v.noiseLp = 0.0f;
  v.a.phase = 0.0f;
  v.b.phase = 0.0f;
  v.amp = Envelope{};
  v.mod = Envelope{};
  startEnvelope(v.amp);
  startEnvelope(v.mod);
  v.svf[0] = SvfStage{};
  v.svf[1] = SvfStage{};
  v.stealing = false;
  v.stealFade = 1.0f;
  v.pending = false;
  newNote(v, true);
  glideTo(v, static_cast<float>(note), glideFrom);
  updateVoice(v, true);
}

Voice& Engine::allocateVoice(bool& mustSteal) {
  mustSteal = false;
  for (Voice& v : voices_)
    if (v.amp.stage == EnvStage::Idle && !v.stealing) return v;
  mustSteal = true;
  // Oldest released voice first, then the oldest; voices already fading out are the last resort.
  Voice* best = nullptr;
  int bestRank = 3;
  for (Voice& v : voices_) {
    const int rank = v.stealing ? 2 : (v.amp.stage == EnvStage::Release ? 0 : 1);
    if (!best || rank < bestRank || (rank == bestRank && v.order < best->order)) {
      best = &v;
      bestRank = rank;
    }
  }
  return *best;
}

Voice* Engine::monoVoice() {
  for (Voice& v : voices_)
    if (v.mono && !v.stealing && v.amp.stage != EnvStage::Idle) return &v;
  return nullptr;
}

void Engine::holdRemove(int note) {
  int out = 0;
  for (int i = 0; i < heldCount_; ++i) {
    if (heldNote_[i] == note) continue;
    heldNote_[out] = heldNote_[i];
    heldVelocity_[out] = heldVelocity_[i];
    ++out;
  }
  heldCount_ = out;
}

void Engine::holdPush(int note, float velocity) {
  holdRemove(note);
  if (heldCount_ == kMaxHeld) {  // more keys than a hand has: forget the oldest
    for (int i = 1; i < kMaxHeld; ++i) {
      heldNote_[i - 1] = heldNote_[i];
      heldVelocity_[i - 1] = heldVelocity_[i];
    }
    --heldCount_;
  }
  heldNote_[heldCount_] = note;
  heldVelocity_[heldCount_] = velocity;
  ++heldCount_;
}

void Engine::pitchBend(float value) {
  if (value != value) return;
  bend_ = clampFloat(value, -1.0f, 1.0f, 0.0f);
}

void Engine::modWheel(float value) {
  if (value != value) return;
  wheel_ = clampFloat(value, 0.0f, 1.0f, 0.0f);
}

void Engine::newNote(Voice& v, bool restartLfo) {
  v.noteRandom = static_cast<float>(hash32(++noteCounter_ * 2891336453U + 0x1B873593U) >> 8) * (1.0f / 16777216.0f);
  if (restartLfo) {
    // A retriggering LFO1 starts its cycle with the note; a free one joins the running clock at its phase.
    lfoReset(v.lfo1, eff_.engine.lfo1_retrigger ? 0.0f : lfo1Clock_, v.order * 2246822519U + 0x27D4EB2FU);
    v.lfoAge = 0.0f;
  }
}

void Engine::stepGlobalModulation() {
  const schema::EngineParams& e = eff_.engine;
  const float step = static_cast<float>(kControlInterval) / sampleRate_;
  lfoAdvance(lfo2_, lfoHz(e.lfo2_sync != 0, e.lfo2_division, e.lfo2_rate, eff_.tempo, 0.0f) * step);
  lfo2Value_ = lfoValue(lfo2_, e.lfo2_shape);
  lfo1Clock_ += lfoHz(e.lfo1_sync != 0, e.lfo1_division, e.lfo1_rate, eff_.tempo, 0.0f) * step;
  lfo1Clock_ -= std::floor(lfo1Clock_);
}

void Engine::noteOn(int note, int velocity) {
  player_.keyOn(clampInt(note, 0, 127), clampInt(velocity, 1, 127));
}

void Engine::noteOff(int note) { player_.keyOff(clampInt(note, 0, 127)); }

void Engine::voiceNoteOn(int note, int velocity) {
  const int n = clampInt(note, 0, 127);
  const int vel = clampInt(velocity, 1, 127);
  const float v01 = static_cast<float>(vel) / 127.0f;
  const int mode = eff_.engine.voice_mode;  // 0 poly, 1 mono, 2 legato
  const float from = lastNote_;
  lastNote_ = static_cast<float>(n);
  if (mode != 0) {
    const bool anyHeld = heldCount_ > 0;
    holdPush(n, v01);
    if (Voice* m = monoVoice()) {
      glideTo(*m, static_cast<float>(n), m->pitch);  // slide on from wherever it is
      m->note = n;
      m->velocity = v01;
      const bool restart = !(mode == 2 && anyHeld);  // legato carries on with its envelopes while a key is down; mono starts them again
      if (restart) {
        startEnvelope(m->amp);
        startEnvelope(m->mod);
      }
      newNote(*m, restart && eff_.engine.lfo1_retrigger != 0);  // a free LFO1 is not disturbed by a new note
      return;
    }
    for (Voice& v : voices_) {  // the mono voice is being stolen: the pending note is the one that counts
      if (v.stealing && v.pendingMono) {
        v.pending = true;
        v.pendingNote = n;
        v.pendingVelocity = v01;
        return;
      }
    }
  } else {
    heldCount_ = 0;
  }
  bool steal = false;
  Voice& v = allocateVoice(steal);
  if (!steal) {
    startVoice(v, n, v01, from, mode != 0);
    return;
  }
  v.stealing = true;
  v.pending = true;
  v.pendingNote = n;
  v.pendingVelocity = v01;
  v.pendingFrom = from;
  v.pendingMono = mode != 0;
  v.order = nextOrder_++;  // a voice already fading is the youngest claim on its slot
}

void Engine::voiceNoteOff(int note) {
  const int n = clampInt(note, 0, 127);
  const int mode = eff_.engine.voice_mode;
  if (mode != 0) {
    holdRemove(n);
    Voice* m = monoVoice();
    if (m && m->note == n && m->amp.stage != EnvStage::Release) {
      if (heldCount_ > 0) {  // another key is still down: back to the most recent one
        glideTo(*m, static_cast<float>(heldNote_[heldCount_ - 1]), m->pitch);
        m->note = heldNote_[heldCount_ - 1];
        m->velocity = heldVelocity_[heldCount_ - 1];
        if (mode == 1) {
          startEnvelope(m->amp);
          startEnvelope(m->mod);
        }
        newNote(*m, mode == 1 && eff_.engine.lfo1_retrigger != 0);
      } else {
        releaseEnvelope(m->amp);
        releaseEnvelope(m->mod);
      }
    }
  }
  for (Voice& v : voices_) {
    if (v.stealing) {
      if (v.pending && v.pendingNote == n) v.pending = false;  // released before it ever started
    } else if (!(mode != 0 && v.mono) && v.amp.stage != EnvStage::Idle && v.amp.stage != EnvStage::Release && v.note == n) {
      releaseEnvelope(v.amp);
      releaseEnvelope(v.mod);
    }
  }
}

void Engine::allNotesOff() {
  player_.allNotesOff();
  heldCount_ = 0;
  for (Voice& v : voices_) {
    if (v.stealing) {
      v.pending = false;
    } else {
      releaseEnvelope(v.amp);
      releaseEnvelope(v.mod);
    }
  }
}

void Engine::renderVoice(Voice& v, int count, float* left, float* right) {
  const float stealStep = 1.0f / (kStealFadeSeconds * sampleRate_);
  for (int i = 0; i < count; ++i) {
    if (v.amp.stage == EnvStage::Idle && !v.stealing) return;  // a stolen voice that went silent still finishes its fade and starts the pending note

    stepEnvelope(v.amp);
    stepEnvelope(v.mod);
    v.g += v.gStep;
    v.k += v.kStep;
    v.wLow += v.wLowStep;
    v.wBand += v.wBandStep;
    v.wHigh += v.wHighStep;
    v.panL += v.panLStep;
    v.panR += v.panRStep;

    v.a.inc += v.a.incStep;
    v.b.inc += v.b.incStep;
    v.ampGain += v.ampGainStep;
    v.a.gain += v.a.gainStep;
    v.b.gain += v.b.gainStep;
    v.a.frame += v.a.frameStep;
    v.b.frame += v.b.frameStep;
    v.fm += v.fmStep;
    v.noiseGain += v.noiseGainStep;

    // Osc B phase-modulates Osc A, and is mixed in at its own level. It is only computed when it is heard or used.
    float mix = 0.0f;
    float modulation = 0.0f;
    if (v.b.gain != 0.0f || v.fm != 0.0f) {
      const float sb = readOsc(v.b, eff_.engine.oscB_table, v.b.phase);
      modulation = v.fm * sb;
      mix += sb * v.b.gain;
    }
    v.b.phase += v.b.inc;
    if (v.b.phase >= 1.0f) v.b.phase -= 1.0f;
    if (v.a.gain != 0.0f) {
      float phase = v.a.phase + modulation;
      phase -= std::floor(phase);
      mix += readOsc(v.a, eff_.engine.oscA_table, phase) * v.a.gain;
    }
    v.a.phase += v.a.inc;
    if (v.a.phase >= 1.0f) v.a.phase -= 1.0f;

    if (v.noiseGain != 0.0f) {
      const float white = nextWhite(v.rng);
      v.noiseLp += v.noiseCoef * (white - v.noiseLp);
      mix += (v.noiseHighPass ? white - v.noiseLp : v.noiseLp) * v.noiseComp * v.noiseGain;
    }

    // Filter: 12 dB is one stage at the resonance; 24 dB puts a stage at a fixed low Q in front of it.
    // The band-pass is scaled by k so that its centre has unity gain.
    if (v.cascade) {
      const SvfOut first = svfTick(v.svf[0], mix, v.g, kFirstStageK);
      mix = v.wLow * first.lp + v.wBand * kFirstStageK * first.bp + v.wHigh * first.hp;
    }
    const SvfOut f = svfTick(v.svf[1], mix, v.g, v.k);
    const float filtered = v.wLow * f.lp + v.wBand * v.k * f.bp + v.wHigh * f.hp;

    float out = filtered * v.amp.value * v.ampGain;
    if (v.stealing) {
      v.stealFade -= stealStep;
      out *= v.stealFade > 0.0f ? v.stealFade : 0.0f;
    }
    left[i] += out * v.panL;
    right[i] += out * v.panR;

    if (v.stealing && v.stealFade <= 0.0f) {
      const bool start = v.pending;
      const int note = v.pendingNote;
      const float vel = v.pendingVelocity;
      const float from = v.pendingFrom;
      const bool mono = v.pendingMono;
      v.stealing = false;
      v.pending = false;
      v.mono = false;
      v.amp = Envelope{};
      v.mod = Envelope{};
      if (start) startVoice(v, note, vel, from, mono);
    }
  }
}

FxParams Engine::fxParams() const {
  const schema::EngineParams& e = eff_.engine;
  FxParams f;
  f.driveAmount = e.fx_drive_amount;
  f.driveMix = e.fx_drive_mix;
  f.chorusRate = e.fx_chorus_rate;
  f.chorusDepth = e.fx_chorus_depth;
  f.chorusMix = e.fx_chorus_mix;
  f.delayTimeMs = delayTimeMs(e.fx_delay_sync != 0, e.fx_delay_time, e.fx_delay_division, eff_.tempo);
  f.delayFeedback = e.fx_delay_feedback;
  f.delayDamping = e.fx_delay_damping;
  f.delayPingPong = e.fx_delay_pingPong != 0;
  f.delayMix = e.fx_delay_mix;
  f.reverbSize = e.fx_reverb_size;
  f.reverbDecay = e.fx_reverb_decay;
  f.reverbDamping = e.fx_reverb_damping;
  f.reverbPreDelay = e.fx_reverb_preDelay;
  f.reverbMix = e.fx_reverb_mix;
  f.toneTilt = e.fx_tone_tilt;
  return f;
}

float Engine::tempo() const {
  const float bpm = externalClock_ ? externalTempo_ : (tempoOverride_ >= kMinTempo ? tempoOverride_ : (morph_ ? morphTempo_ : patch_.tempo));
  return clampFloat(bpm, kMinTempo, kMaxTempo, 120.0f);
}

void Engine::setTempoOverride(float bpm) {
  const float v = clampFloat(bpm, 0.0f, kMaxTempo, 0.0f);
  tempoOverride_ = v < kMinTempo ? 0.0f : v;  // below 1 BPM (or NaN) clears it
  refreshEffective();
}

void Engine::setClock(float tempoBpm, float beat, bool running) {
  externalClock_ = true;
  externalTempo_ = clampFloat(tempoBpm, kMinTempo, kMaxTempo, 120.0f);
  beat_ = std::fmod(clampFloat(beat, 0.0f, 1e9f, 0.0f), PatternPlayer::kBeatWrap);
  refreshEffective();
  player_.setBeat(beat_, true);
  // A host's transport only gives the Pattern its timing: it never starts or stops it (notes do, or Play in Perform mode).
  externalRunning_ = running;
}

void Engine::useInternalClock() {
  externalClock_ = false;
  externalRunning_ = false;
  refreshEffective();
}

void Engine::transport(bool play) {
  player_.setBeat(beat_, externalClock_);
  if (play)
    player_.play();
  else
    player_.stop();
}

// The Pattern follows a beat clock. Its tempo is read again only when a step starts (or while no Pattern runs), so a
// tempo change takes effect from the next step; a host's clock is followed as it comes.
void Engine::patternTick() {
  player_.setBeat(beat_, externalClock_);
  const bool stepped = player_.advance(sampleCount_);
  if (externalClock_ || stepped || !player_.running()) clockTempo_ = tempo();
  const float beats = clockTempo_ / 60.0f * static_cast<float>(kControlInterval) / sampleRate_;
  player_.elapse(beats);
  beat_ += beats;
  if (beat_ >= PatternPlayer::kBeatWrap) beat_ -= PatternPlayer::kBeatWrap;
}

void Engine::process(float* left, float* right, int frames) {
  if (frames < 0) frames = 0;
  for (int i = 0; i < frames; ++i) {
    left[i] = 0.0f;
    right[i] = 0.0f;
  }
  int done = 0;
  while (done < frames) {
    if (samplesToControl_ == 0) {
      patternTick();
      stepMotion();
      stepGlobalModulation();
      for (Voice& v : voices_)
        if (v.amp.stage != EnvStage::Idle) updateVoice(v, false);
      samplesToControl_ = kControlInterval;
    }
    const int n = frames - done < samplesToControl_ ? frames - done : samplesToControl_;
    for (Voice& v : voices_) renderVoice(v, n, left + done, right + done);
    fx_.process(fxParams(), left + done, right + done, n);
    done += n;
    sampleCount_ += static_cast<uint32_t>(n);
    samplesToControl_ -= n;
  }
}

}  // namespace llmsynth
