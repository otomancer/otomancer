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

Instrument::Instrument() = default;

bool Instrument::activate(double sampleRate) {
  if (!(sampleRate > 0.0 && std::isfinite(sampleRate))) return false;
  {
    const std::lock_guard<std::mutex> lock(g_initMutex);
    engine_.init(static_cast<float>(sampleRate));
  }
  reset();
  return true;
}

bool Instrument::loadPatchBlob(const void* blob, size_t bytes) {
  if (bytes != static_cast<size_t>(llmsynth::schema::kPatchBlobSize)) return false;
  std::memcpy(engine_.patchBuffer(0), blob, bytes);
  return engine_.loadPatch(0, static_cast<int>(bytes)) == 0;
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

void Instrument::midi(uint8_t status, uint8_t data1, uint8_t data2) {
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
    left += n;
    right += n;
    frames -= n;
  }
}

}  // namespace otomancer
