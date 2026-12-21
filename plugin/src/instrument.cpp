#include "instrument.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iterator>
#include <mutex>

namespace otomancer {

namespace {
// Engine::init fills the core's global wavetables the first time: initialisations of two instances must not overlap.
std::mutex g_initMutex;
}  // namespace

namespace {
constexpr int kCcMacro1 = 16, kCcMorphPosition = 20;  // CC 16-19 are Macros 1-4
constexpr double kVolumeMinDb = -60.0, kVolumeMaxDb = 6.0;
constexpr double kGainRampSeconds = 0.01;  // a full-scale gain change takes this long, so a change never steps
}  // namespace

Instrument::Instrument() {
  for (auto& p : params_) p.store(0.0, std::memory_order_relaxed);
  static_assert(std::atomic<double>::is_always_lock_free, "parameters are read from the main thread while the audio thread writes them");
}

void Instrument::setParam(uint32_t id, double value) {
  if (id >= kParamCount || !std::isfinite(value)) return;
  const double lo = id == kParamOutputVolume ? kVolumeMinDb : 0.0, hi = id == kParamOutputVolume ? kVolumeMaxDb : 1.0;
  params_[id].store(std::clamp(value, lo, hi), std::memory_order_relaxed);
  applyParam(id);
}

double Instrument::param(uint32_t id) const { return id < kParamCount ? params_[id].load(std::memory_order_relaxed) : 0.0; }

void Instrument::applyParam(uint32_t id) {
  if (!activated_) return;
  const double v = param(id);
  if (id <= kParamMacro4) engine_.setMacro(static_cast<int>(id), static_cast<float>(v));
  else if (id == kParamMorphPosition) engine_.morphPosition(static_cast<float>(v));  // ignored by the core unless engaged
  else if (id == kParamOutputVolume) gainTarget_ = v <= kVolumeMinDb ? 0.0f : static_cast<float>(std::pow(10.0, v / 20.0));
}

bool Instrument::activate(double sampleRate) {
  if (!(sampleRate > 0.0 && std::isfinite(sampleRate))) return false;
  {
    const std::lock_guard<std::mutex> lock(g_initMutex);
    engine_.init(static_cast<float>(sampleRate));
  }
  activated_ = true;
  gainStep_ = static_cast<float>(1.0 / (kGainRampSeconds * sampleRate));
  for (uint32_t id = 0; id < kParamCount; ++id) applyParam(id);
  gain_ = gainTarget_;  // a fresh start has no ramp
  reset();
  return true;
}

bool Instrument::loadPatchBlob(const void* blob, size_t bytes) {
  if (bytes != static_cast<size_t>(llmsynth::schema::kPatchBlobSize)) return false;
  std::memcpy(engine_.patchBuffer(0), blob, bytes);
  if (!activated_ || engine_.loadPatch(0, static_cast<int>(bytes)) != 0) return false;
  for (uint32_t id = kParamMacro1; id <= kParamMacro4; ++id) applyParam(id);  // the host's Macro positions, not the Patch's stored ones
  return true;
}

void Instrument::seed(uint32_t seed) { engine_.seed(seed); }

void Instrument::noteOn(int note, int velocity) {
  if (note < 0 || note > 127) return;
  pedalHeld_[note] = false;
  engine_.noteOn(note, std::clamp(velocity, 1, 127));
}

void Instrument::noteOff(int note) {
  if (note < 0 || note > 127) return;
  if (sustain_) {
    pedalHeld_[note] = true;
    return;
  }
  engine_.noteOff(note);
}

void Instrument::allNotesOff() {
  std::fill(std::begin(pedalHeld_), std::end(pedalHeld_), false);
  engine_.allNotesOff();
}

void Instrument::reset() {
  allNotesOff();
  sustain_ = false;
  engine_.pitchBend(0.0f);
  engine_.modWheel(0.0f);
}

void Instrument::releasePedal() {
  for (int n = 0; n < 128; ++n) {
    if (!pedalHeld_[n]) continue;
    pedalHeld_[n] = false;
    engine_.noteOff(n);
  }
}

int Instrument::midi(uint8_t status, uint8_t data1, uint8_t data2) {
  const int d1 = data1 & 0x7F, d2 = data2 & 0x7F;
  switch (status & 0xF0) {
    case 0x80: noteOff(d1); break;
    case 0x90:
      if (d2 == 0) noteOff(d1);
      else noteOn(d1, d2);
      break;
    case 0xE0: {  // pitch bend: 14 bits, centre 8192
      const int v = d1 | (d2 << 7);
      engine_.pitchBend(v >= 8192 ? static_cast<float>(v - 8192) / 8191.0f : static_cast<float>(v - 8192) / 8192.0f);
      break;
    }
    case 0xB0:
      if (d1 >= kCcMacro1 && d1 <= kCcMorphPosition) {
        const uint32_t id = d1 == kCcMorphPosition ? kParamMorphPosition : static_cast<uint32_t>(kParamMacro1 + (d1 - kCcMacro1));
        setParam(id, static_cast<double>(d2) / 127.0);
        return static_cast<int>(id);
      }
      if (d1 == 1) {
        engine_.modWheel(static_cast<float>(d2) / 127.0f);
      } else if (d1 == 64) {
        const bool down = d2 >= 64;
        if (sustain_ && !down) releasePedal();
        sustain_ = down;
      } else if (d1 == 120 || d1 == 123) {
        allNotesOff();
      }
      break;
    default: break;
  }
  return -1;
}

void Instrument::setClock(double tempoBpm, double beatPosition, bool running) {
  const float beat = static_cast<float>(std::fmod(beatPosition, static_cast<double>(llmsynth::PatternPlayer::kBeatWrap)));
  engine_.setClock(static_cast<float>(tempoBpm), beat, running);
}

void Instrument::useInternalClock() { engine_.useInternalClock(); }

void Instrument::render(float* left, float* right, int frames) {
  while (frames > 0) {
    const int n = std::min(frames, llmsynth::kMaxBlockFrames);
    engine_.process(left, right, n);
    if (gain_ != 1.0f || gainTarget_ != 1.0f) {
      for (int i = 0; i < n; ++i) {
        gain_ += std::clamp(gainTarget_ - gain_, -gainStep_, gainStep_);
        left[i] *= gain_;
        right[i] *= gain_;
      }
    }
    left += n;
    right += n;
    frames -= n;
  }
}

}  // namespace otomancer
