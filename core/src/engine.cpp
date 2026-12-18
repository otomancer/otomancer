#include "engine.h"

#include <cmath>
#include <cstring>

#include "sanitize.h"
#include "wavetables.h"

namespace llmsynth {

namespace {

using schema::ParamInfo;

constexpr float kStealFadeSeconds = 0.003f;  // 2-5 ms fade when a voice is stolen
constexpr float kSilence = 1e-4f;            // release ends here (-80 dB)
constexpr float kAttackTarget = 1.3f;        // attack is an RC rise towards 1.3, stopping at 1
constexpr float kDriftRate = 0.15f;       // Hz: the bandwidth of each of the two low-pass stages of the pitch wander ("slow")
constexpr float kAttackShape = 1.4663371f;   // ln(1.3 / (1.3 - 1)): the RC time constants needed to reach 1

float dbToLinear(float db) { return std::pow(10.0f, db / 20.0f); }

// Envelope time conventions (docs/patch-schema.md):
//  - attack: an RC rise towards 1.3 that stops at 1; `attack` is the time to reach 1.
//  - decay: an exponential fall from 1 towards the sustain level that has closed all but 0.1 % (-60 dB) of the
//    distance after `decay` ms, where the stage ends and sustain is held: "time to fall to sustain".
//  - release: an exponential fall by 60 dB (to silence) in `release` ms.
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

uint32_t hash32(uint32_t x) {
  x ^= x >> 16;
  x *= 0x7feb352dU;
  x ^= x >> 15;
  x *= 0x846ca68bU;
  x ^= x >> 16;
  return x;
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

void tuneOsc(Voice::Osc& o, float note, int octave, int semitone, float fineCents, float driftCents, float sampleRate) {
  const float semis = note - 69.0f + 12.0f * static_cast<float>(octave) + static_cast<float>(semitone) + (fineCents + driftCents) * 0.01f;
  const float freq = 440.0f * std::exp2(semis / 12.0f);
  o.inc = freq / sampleRate;
  if (o.inc > 0.5f) o.inc = 0.5f;
  o.mip = mipForFrequency(freq, sampleRate);
}

}  // namespace

void Engine::init(float sampleRate) {
  sampleRate_ = clampFloat(sampleRate, kMinSampleRate, kMaxSampleRate, 48000.0f);
  generateWavetables();
  driftCoef_ = 1.0f - std::exp(-6.2831853f * kDriftRate * static_cast<float>(kControlInterval) / sampleRate_);
  // Variance of white noise (0.577 RMS) through two identical one-pole low-passes: k (1 + a^2) / (2 - k)^3, a = 1 - k.
  const float a = 1.0f - driftCoef_;
  driftScale_ = 0.5f / (0.57735027f * std::sqrt(driftCoef_ * (1.0f + a * a) / ((2.0f - driftCoef_) * (2.0f - driftCoef_) * (2.0f - driftCoef_))));
  schema::setDefaults(patch_);
  std::memset(staging_, 0, sizeof(staging_));
  for (Voice& v : voices_) v = Voice{};
  nextOrder_ = 1;
  samplesToControl_ = 0;
}

void* Engine::patchBuffer(int slot) { return staging_[clampInt(slot, 0, 1)]; }

int Engine::loadPatch(int slot) {
  const int s = clampInt(slot, 0, 1);
  schema::PatchBlob blob;
  std::memcpy(&blob, staging_[s], sizeof(blob));
  if (blob.schemaVersion != schema::kSchemaVersion) return -1;
  sanitizeBlob(blob);
  std::memcpy(staging_[s], &blob, sizeof(blob));  // the host can read back what was accepted
  if (s == 0) patch_ = blob;  // slot B is validated but only used once Morph exists
  return 0;
}

void Engine::setParam(int id, float value) {
  if (id < 0 || id >= schema::kParamCount) return;
  storeParam(patch_, schema::kParams[id], value);
}

int Engine::activeVoices() const {
  int n = 0;
  for (const Voice& v : voices_)
    if (v.stage != EnvStage::Idle) ++n;
  return n;
}

void Engine::updateVoice(Voice& v, bool snap) {
  const schema::EngineParams& e = patch_.engine;
  const float note = static_cast<float>(v.note);
  // Drift: white noise through two one-pole low-passes at kDriftRate (a smooth, slow curve), advanced once per
  // control interval and scaled so that its standard deviation is half of the range: it swings about +-voice.drift cents.
  if (!snap) {
    v.driftStage += driftCoef_ * (nextWhite(v.driftRng) - v.driftStage);
    v.drift += driftCoef_ * (v.driftStage - v.drift);
  }
  float wander = v.drift * driftScale_;
  wander = wander < -1.0f ? -1.0f : (wander > 1.0f ? 1.0f : wander);
  const float driftCents = wander * e.voice_drift;
  tuneOsc(v.a, note, e.oscA_octave, e.oscA_semitone, e.oscA_fine, driftCents, sampleRate_);
  tuneOsc(v.b, note, e.oscB_octave, e.oscB_semitone, e.oscB_fine, driftCents, sampleRate_);

  const float velocityGain = 1.0f - (e.ampEnv_velocity * 0.01f) * (1.0f - v.velocity);
  const float voiceGain = dbToLinear(e.voice_level) * velocityGain;
  approach(v.a.gain, v.a.gainStep, e.oscA_level * 0.01f * voiceGain, snap);
  approach(v.b.gain, v.b.gainStep, e.oscB_level * 0.01f * voiceGain, snap);
  approach(v.a.frame, v.a.frameStep, e.oscA_position * 0.01f * static_cast<float>(kTableFrames - 1), snap);
  approach(v.b.frame, v.b.frameStep, e.oscB_position * 0.01f * static_cast<float>(kTableFrames - 1), snap);
  approach(v.noiseGain, v.noiseGainStep, e.noise_level * 0.01f * voiceGain, snap);
  noiseColour(v, e.noise_color, sampleRate_);
  // oscA.fm 100 % is a phase-modulation index of 2 pi rad: one cycle of A's phase per unit of B's output.
  approach(v.fm, v.fmStep, e.oscA_fm * 0.01f, snap);

  v.attackCoeff = 1.0f - std::exp(-kAttackShape / (e.ampEnv_attack * 0.001f * sampleRate_));
  v.decayFactor = fallFactor(e.ampEnv_decay, sampleRate_);
  v.releaseFactor = fallFactor(e.ampEnv_release, sampleRate_);
  v.sustain = e.ampEnv_sustain * 0.01f;
}

void Engine::startVoice(Voice& v, int note, float velocity) {
  v.stage = EnvStage::Attack;
  v.note = note;
  v.velocity = velocity;
  v.order = nextOrder_++;
  v.rng = hash32(v.order * 2654435761U + 0x9E3779B9U) | 1U;
  v.driftRng = hash32(v.order * 2246822519U + 0x7F4A7C15U) | 1U;
  v.driftStage = v.drift = 0.5f * nextWhite(v.driftRng) / driftScale_;  // start inside the stationary range: voices differ at once
  v.noiseLp = 0.0f;
  v.a.phase = 0.0f;
  v.b.phase = 0.0f;
  v.env = 0.0f;
  v.stealing = false;
  v.stealFade = 1.0f;
  v.pending = false;
  updateVoice(v, true);
}

Voice& Engine::allocateVoice(bool& mustSteal) {
  mustSteal = false;
  for (Voice& v : voices_)
    if (v.stage == EnvStage::Idle) return v;
  mustSteal = true;
  // Oldest released voice first, then the oldest; voices already fading out are the last resort.
  Voice* best = nullptr;
  int bestRank = 3;
  for (Voice& v : voices_) {
    const int rank = v.stealing ? 2 : (v.stage == EnvStage::Release ? 0 : 1);
    if (!best || rank < bestRank || (rank == bestRank && v.order < best->order)) {
      best = &v;
      bestRank = rank;
    }
  }
  return *best;
}

void Engine::noteOn(int note, int velocity) {
  const int n = clampInt(note, 0, 127);
  const int vel = clampInt(velocity, 1, 127);
  const float v01 = static_cast<float>(vel) / 127.0f;
  bool steal = false;
  Voice& v = allocateVoice(steal);
  if (!steal) {
    startVoice(v, n, v01);
    return;
  }
  v.stealing = true;
  v.pending = true;
  v.pendingNote = n;
  v.pendingVelocity = v01;
  v.order = nextOrder_++;  // a voice already fading is the youngest claim on its slot
}

void Engine::noteOff(int note) {
  const int n = clampInt(note, 0, 127);
  for (Voice& v : voices_) {
    if (v.stealing) {
      if (v.pending && v.pendingNote == n) v.pending = false;  // released before it ever started
    } else if (v.stage != EnvStage::Idle && v.stage != EnvStage::Release && v.note == n) {
      v.stage = EnvStage::Release;
    }
  }
}

void Engine::allNotesOff() {
  for (Voice& v : voices_) {
    if (v.stealing) v.pending = false;
    else if (v.stage != EnvStage::Idle) v.stage = EnvStage::Release;
  }
}

void Engine::renderVoice(Voice& v, int count, float* left, float* right) {
  const float stealStep = 1.0f / (kStealFadeSeconds * sampleRate_);
  for (int i = 0; i < count; ++i) {
    if (v.stage == EnvStage::Idle) return;

    switch (v.stage) {
      case EnvStage::Attack:
        v.env += (kAttackTarget - v.env) * v.attackCoeff;
        if (v.env >= 1.0f) {
          v.env = 1.0f;
          v.stage = EnvStage::Decay;
        }
        break;
      case EnvStage::Decay:
        v.env = v.sustain + (v.env - v.sustain) * v.decayFactor;
        if (v.env - v.sustain <= kSettle * (1.0f - v.sustain)) {
          v.env = v.sustain;
          v.stage = EnvStage::Sustain;
        }
        break;
      case EnvStage::Sustain:
        v.env = v.sustain;
        break;
      case EnvStage::Release:
        v.env *= v.releaseFactor;
        if (v.env < kSilence) {
          v.env = 0.0f;
          v.stage = EnvStage::Idle;
        }
        break;
      case EnvStage::Idle:
        return;
    }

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
      const float sb = readOsc(v.b, patch_.engine.oscB_table, v.b.phase);
      modulation = v.fm * sb;
      mix += sb * v.b.gain;
    }
    v.b.phase += v.b.inc;
    if (v.b.phase >= 1.0f) v.b.phase -= 1.0f;
    if (v.a.gain != 0.0f) {
      float phase = v.a.phase + modulation;
      phase -= std::floor(phase);
      mix += readOsc(v.a, patch_.engine.oscA_table, phase) * v.a.gain;
    }
    v.a.phase += v.a.inc;
    if (v.a.phase >= 1.0f) v.a.phase -= 1.0f;

    if (v.noiseGain != 0.0f) {
      const float white = nextWhite(v.rng);
      v.noiseLp += v.noiseCoef * (white - v.noiseLp);
      mix += (v.noiseHighPass ? white - v.noiseLp : v.noiseLp) * v.noiseComp * v.noiseGain;
    }

    float out = mix * v.env;
    if (v.stealing) {
      v.stealFade -= stealStep;
      out *= v.stealFade > 0.0f ? v.stealFade : 0.0f;
    }
    left[i] += out;
    right[i] += out;

    if (v.stealing && v.stealFade <= 0.0f) {
      const bool start = v.pending;
      const int note = v.pendingNote;
      const float vel = v.pendingVelocity;
      v.stealing = false;
      v.pending = false;
      v.stage = EnvStage::Idle;
      v.env = 0.0f;
      if (start) startVoice(v, note, vel);
    }
  }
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
      for (Voice& v : voices_)
        if (v.stage != EnvStage::Idle) updateVoice(v, false);
      samplesToControl_ = kControlInterval;
    }
    const int n = frames - done < samplesToControl_ ? frames - done : samplesToControl_;
    for (Voice& v : voices_) renderVoice(v, n, left + done, right + done);
    done += n;
    samplesToControl_ -= n;
  }
}

}  // namespace llmsynth
