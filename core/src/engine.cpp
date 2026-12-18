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

}  // namespace

void Engine::init(float sampleRate) {
  sampleRate_ = clampFloat(sampleRate, kMinSampleRate, kMaxSampleRate, 48000.0f);
  generateWavetables();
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
  const float semis = static_cast<float>(v.note - 69) + 12.0f * static_cast<float>(e.oscA_octave) +
                      static_cast<float>(e.oscA_semitone) + e.oscA_fine * 0.01f;
  const float freq = 440.0f * std::exp2(semis / 12.0f);
  v.inc = freq / sampleRate_;
  if (v.inc > 0.5f) v.inc = 0.5f;
  v.mip = mipForFrequency(freq, sampleRate_);

  const float velocityGain = 1.0f - (e.ampEnv_velocity * 0.01f) * (1.0f - v.velocity);
  const float gainTarget = e.oscA_level * 0.01f * dbToLinear(e.voice_level) * velocityGain;
  const float frameTarget = e.oscA_position * 0.01f * static_cast<float>(kTableFrames - 1);
  if (snap) {
    v.gain = gainTarget;
    v.frame = frameTarget;
    v.gainStep = 0.0f;
    v.frameStep = 0.0f;
  } else {
    // Linear smoothing over the control interval, so parameter edits do not zipper.
    v.gainStep = (gainTarget - v.gain) / static_cast<float>(kControlInterval);
    v.frameStep = (frameTarget - v.frame) / static_cast<float>(kControlInterval);
  }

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
  v.phase = 0.0f;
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

    v.gain += v.gainStep;
    v.frame += v.frameStep;

    // Osc A: linear interpolation inside a frame and between the two neighbouring frames.
    const float pos = v.phase * static_cast<float>(kTableSize);
    const int i0 = static_cast<int>(pos) & (kTableSize - 1);
    const int i1 = (i0 + 1) & (kTableSize - 1);
    const float fx = pos - std::floor(pos);
    const float fr = v.frame < 0.0f ? 0.0f : (v.frame > static_cast<float>(kTableFrames - 1) ? static_cast<float>(kTableFrames - 1) : v.frame);
    const int f0 = static_cast<int>(fr);
    const int f1 = f0 + 1 < kTableFrames ? f0 + 1 : f0;
    const float ff = fr - static_cast<float>(f0);
    const float* a = tableFrame(v.mip, f0);
    const float* b = tableFrame(v.mip, f1);
    const float sa = a[i0] + (a[i1] - a[i0]) * fx;
    const float sb = b[i0] + (b[i1] - b[i0]) * fx;
    const float sample = sa + (sb - sa) * ff;

    v.phase += v.inc;
    if (v.phase >= 1.0f) v.phase -= 1.0f;

    float out = sample * v.env * v.gain;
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
