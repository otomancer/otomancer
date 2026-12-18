// Procedurally generated, mip-mapped wavetables: 32 tables x 32 frames, each frame 2048 samples at mip 0. Generated
// once in llm_init with the same code on every target; no asset files (Patch schema, Wavetables).
#pragma once

namespace llmsynth {

inline constexpr int kTableCount = 32;
inline constexpr int kTableSize = 2048;  // samples of a frame at mip 0
inline constexpr int kTableFrames = 32;
// Mip level m holds the first (256 >> m) harmonics in 2048 >> m samples (always 8 samples for the top harmonic),
// so a table can be chosen that does not alias.
inline constexpr int kMipLevels = 9;
inline constexpr int kMaxHarmonics = 256;

// Fills the tables (about 17 MB of static storage). Deterministic, so a second call is a no-op.
void generateWavetables();

// Samples per frame of a mip level (a power of two, so a phase can be wrapped with `length - 1`).
inline constexpr int mipLength(int mip) { return kTableSize >> mip; }

// One table frame of one mip level: mipLength(mip) floats. Indices are clamped.
const float* tableFrame(int table, int mip, int frame);

// The mip level whose highest harmonic stays below Nyquist for the given fundamental (in Hz).
int mipForFrequency(float frequency, float sampleRate);

}  // namespace llmsynth
