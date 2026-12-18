// Integer hashing for the deterministic pseudo-randomness of the core (wavetable recipes, per-voice noise seeds):
// integer arithmetic only, so every target produces the same numbers.
#pragma once
#include <cstdint>

namespace llmsynth {

inline uint32_t hash32(uint32_t x) {
  x ^= x >> 16;
  x *= 0x7feb352dU;
  x ^= x >> 15;
  x *= 0x846ca68bU;
  x ^= x >> 16;
  return x;
}

}  // namespace llmsynth
