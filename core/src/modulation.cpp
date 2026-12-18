#include "modulation.h"

#include <cmath>

#include "hash.h"

namespace llmsynth {

namespace {

constexpr float kBeats[15] = {0.125f, 1.0f / 6.0f, 0.25f, 0.375f, 1.0f / 3.0f, 0.5f, 0.75f, 2.0f / 3.0f,
                              1.0f,   1.5f,        2.0f,  4.0f,   8.0f,        16.0f, 32.0f};
constexpr float kTwoPi = 6.2831853f;

// A random value in [-1, 1) from the LFO's own generator.
float draw(Lfo& lfo) {
  lfo.rng = hash32(lfo.rng + 0x9E3779B9U) | 1U;
  return static_cast<float>(static_cast<int32_t>(lfo.rng)) * (1.0f / 2147483648.0f);
}

}  // namespace

float divisionBeats(int division) {
  const int d = division < 0 ? 0 : (division > 14 ? 14 : division);
  return kBeats[d];
}

float syncedLfoHz(int division, float tempoBpm) {
  const float bpm = tempoBpm < 1.0f ? 1.0f : tempoBpm;
  return bpm / 60.0f / divisionBeats(division);
}

void lfoReset(Lfo& lfo, float phase, uint32_t seed) {
  lfo.phase = phase;
  lfo.rng = hash32(seed) | 1U;
  lfo.from = draw(lfo);
  lfo.to = draw(lfo);
}

void lfoAdvance(Lfo& lfo, float increment) {
  lfo.phase += increment;
  if (lfo.phase >= 1.0f) {
    lfo.phase -= std::floor(lfo.phase);
    lfo.from = lfo.to;
    lfo.to = draw(lfo);
  }
}

float lfoValue(const Lfo& lfo, int shape) {
  const float p = lfo.phase;
  switch (shape) {
    case 0:
      return std::sin(kTwoPi * p);
    case 1:
      return p < 0.25f ? 4.0f * p : (p < 0.75f ? 2.0f - 4.0f * p : 4.0f * p - 4.0f);
    case 2:
      return 2.0f * p - 1.0f;
    case 3:
      return p < 0.5f ? 1.0f : -1.0f;
    case 4:
      return lfo.from;
    default: {
      const float s = p * p * (3.0f - 2.0f * p);
      return lfo.from + (lfo.to - lfo.from) * s;
    }
  }
}

}  // namespace llmsynth
