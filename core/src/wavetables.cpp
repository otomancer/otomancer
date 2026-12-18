#include "wavetables.h"

#include <cmath>

namespace llmsynth {

namespace {

constexpr float kPi = 3.14159265358979323846f;

// basic-shapes: sine -> triangle -> saw -> square, saw at the 50 % position (Patch schema, Wavetables).
constexpr int kShapeCount = 4;
constexpr float kShapeAnchor[kShapeCount] = {0.0f, 0.25f, 0.5f, 1.0f};

// Partial amplitude of harmonic h (1-based) of each shape, all in sine phase.
float shapeAmplitude(int shape, int h) {
  switch (shape) {
    case 0: return h == 1 ? 1.0f : 0.0f;
    case 1: return (h % 2 == 0) ? 0.0f : ((h % 4 == 1) ? 1.0f : -1.0f) / static_cast<float>(h * h);
    case 2: return 1.0f / static_cast<float>(h);
    default: return (h % 2 == 0) ? 0.0f : 1.0f / static_cast<float>(h);
  }
}

float frameAmplitude(int frame, int h) {
  const float t = static_cast<float>(frame) / static_cast<float>(kTableFrames - 1);
  int s = 0;
  while (s < kShapeCount - 2 && t > kShapeAnchor[s + 1]) ++s;
  const float span = kShapeAnchor[s + 1] - kShapeAnchor[s];
  const float w = (t - kShapeAnchor[s]) / span;
  return shapeAmplitude(s, h) * (1.0f - w) + shapeAmplitude(s + 1, h) * w;
}

float g_sine[kTableSize];
float g_tables[kMipLevels][kTableFrames][kTableSize];

}  // namespace

void generateWavetables() {
  for (int i = 0; i < kTableSize; ++i)
    g_sine[i] = std::sin(2.0f * kPi * static_cast<float>(i) / static_cast<float>(kTableSize));

  for (int frame = 0; frame < kTableFrames; ++frame) {
    float scale = 1.0f;
    for (int mip = 0; mip < kMipLevels; ++mip) {
      float* out = g_tables[mip][frame];
      for (int i = 0; i < kTableSize; ++i) out[i] = 0.0f;
      const int harmonics = kMaxHarmonics >> mip;
      for (int h = 1; h <= harmonics; ++h) {
        const float a = frameAmplitude(frame, h);
        if (a == 0.0f) continue;
        for (int i = 0; i < kTableSize; ++i) out[i] += a * g_sine[(h * i) & (kTableSize - 1)];
      }
      if (mip == 0) {
        // Every frame peaks at 1 (the same scale for all mips of the frame, so a mip change does not jump in level).
        float peak = 0.0f;
        for (int i = 0; i < kTableSize; ++i) peak = std::fabs(out[i]) > peak ? std::fabs(out[i]) : peak;
        scale = peak > 0.0f ? 1.0f / peak : 1.0f;
      }
      for (int i = 0; i < kTableSize; ++i) out[i] *= scale;
    }
  }
}

const float* tableFrame(int mip, int frame) {
  if (mip < 0) mip = 0;
  if (mip >= kMipLevels) mip = kMipLevels - 1;
  if (frame < 0) frame = 0;
  if (frame >= kTableFrames) frame = kTableFrames - 1;
  return g_tables[mip][frame];
}

int mipForFrequency(float frequency, float sampleRate) {
  const float nyquist = 0.5f * sampleRate;
  for (int mip = 0; mip < kMipLevels - 1; ++mip)
    if (static_cast<float>(kMaxHarmonics >> mip) * frequency <= nyquist) return mip;
  return kMipLevels - 1;
}

}  // namespace llmsynth
