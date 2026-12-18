// Modulation building blocks: the LFO oscillator and tempo divisions. The routing (sources, slots, destinations) is
// in the engine. Fixed storage, no heap; integer pseudo-randomness only, so every target produces the same numbers.
#pragma once
#include <cstdint>

namespace llmsynth {

// Length in beats (quarter notes) of an entry of the Divisions list of docs/patch-schema.md
// (1/32 ... 1/1, 2/1, 4/1, 8/1, with triplets and dotted values), by its index. An out-of-range index is clamped.
float divisionBeats(int division);

// Frequency in Hz of a synced LFO: one cycle per division at the Patch tempo.
float syncedLfoHz(int division, float tempoBpm);

// An LFO: a phase and, for the random shapes, the values it moves between. Shapes are the `lfo*.shape` enum order.
struct Lfo {
  float phase = 0.0f;  // 0..1
  uint32_t rng = 1;
  float from = 0.0f;   // random shapes: the value of the cycle that ended, and the one now being approached
  float to = 0.0f;
};

// Restarts the cycle at `phase` and draws fresh random values from `seed`.
void lfoReset(Lfo& lfo, float phase, uint32_t seed);

// Moves the phase on by `increment` cycles (a fraction below 1); the random shapes draw a new value at each wrap.
void lfoAdvance(Lfo& lfo, float increment);

// The output, -1..+1:
//  sine, triangle: start at 0 and rise; saw: rises from -1 to +1; square: +1 for the first half, then -1;
//  sample-hold: a random value held for each cycle; smooth-random: random values joined by a smooth curve.
float lfoValue(const Lfo& lfo, int shape);

}  // namespace llmsynth
