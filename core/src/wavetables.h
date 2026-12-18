// Procedurally generated, mip-mapped wavetables. Generated once in llm_init with the same code on every target.
#pragma once

namespace llmsynth {

inline constexpr int kTableSize = 2048;
inline constexpr int kTableFrames = 32;
// Mip level m holds the first (256 >> m) harmonics, so a table can be chosen that does not alias.
inline constexpr int kMipLevels = 9;
inline constexpr int kMaxHarmonics = 256;

// Fills the tables. Only `basic-shapes` exists in this version; every other table index reads it until its
// recipe is written (Patch schema, Wavetables).
void generateWavetables();

// One table frame of one mip level: kTableSize floats.
const float* tableFrame(int mip, int frame);

// The mip level whose highest harmonic stays below Nyquist for the given fundamental (in Hz).
int mipForFrequency(float frequency, float sampleRate);

}  // namespace llmsynth
