// Native tests of the generated wavetables, through the wavetables interface (src/wavetables.h): the 32 tables of
// Patch schema v1 exist, are normalized and band-limited per mip level, and sweep as documented.
#include <chrono>
#include <cmath>
#include <cstdio>
#include <string_view>

#include "check.h"
#include "patch_schema.h"
#include "wavetables.h"

using namespace llmsynth;

// Amplitude of harmonic h of a table frame (a plain DFT, independent of the generator's FFT).
static double harmonic(const float* frame, int length, int h) {
  double re = 0.0, im = 0.0;
  for (int n = 0; n < length; ++n) {
    const double a = 2.0 * M_PI * static_cast<double>(h) * n / length;
    re += frame[n] * std::cos(a);
    im += frame[n] * std::sin(a);
  }
  return 2.0 * std::sqrt(re * re + im * im) / length;
}

static double peakOf(const float* frame, int length) {
  double p = 0.0;
  for (int n = 0; n < length; ++n) p = std::fmax(p, std::fabs(frame[n]));
  return p;
}

static double distance(const float* a, const float* b, int length) {
  double d = 0.0;
  for (int n = 0; n < length; ++n) d = std::fmax(d, std::fabs(a[n] - b[n]));
  return d;
}

static int index(const char* name) {
  for (int i = 0; i < schema::kWavetableCount; ++i)
    if (std::string_view(schema::kWavetableNames[i]) == name) return i;
  std::fprintf(stderr, "no wavetable named %s\n", name);
  ++g_failures;
  return 0;
}

static void testGenerationTimeIsMeasured() {
  const auto start = std::chrono::steady_clock::now();
  generateWavetables();
  const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
  std::printf("wavetable generation: %.1f ms (native, this build type)\n", ms);
  CHECK(ms < 3000.0);  // the hard limits (500 ms in the worklet, 3 s on the Daisy) are measured on those targets
}

static void testThereAre32TablesOf32FramesOf2048Samples() {
  CHECK(kTableCount == schema::kWavetableCount);
  CHECK(kTableCount == 32);
  CHECK(kTableFrames == 32);
  CHECK(mipLength(0) == 2048);
  CHECK(mipLength(1) == 1024);
}

static void testEveryFrameIsNormalizedAndFinite() {
  for (int t = 0; t < kTableCount; ++t)
    for (int f = 0; f < kTableFrames; ++f)
      for (int mip = 0; mip < kMipLevels; ++mip) {
        const float* fr = tableFrame(t, mip, f);
        bool finite = true;
        for (int n = 0; n < mipLength(mip); ++n) finite = finite && std::isfinite(fr[n]);
        CHECK(finite);
        const double peak = peakOf(fr, mipLength(mip));
        if (mip == 0) {
          if (std::fabs(peak - 1.0) > 1e-3) std::fprintf(stderr, "table %d frame %d peak %g\n", t, f, peak);
          CHECK_ABS(peak, 1.0, 1e-3);
        } else {
          // The same scale as mip 0, so a mip change does not jump in level. A mip may be silent when a table has
          // no partial below its limit (chime starts at harmonic 8): its partials would alias there.
          if (peak >= 1.5 || (mip <= 2 && peak <= 0.0)) std::fprintf(stderr, "table %d frame %d mip %d peak %g\n", t, f, mip, peak);
          CHECK(peak < 1.5);
          if (mip <= 2) CHECK(peak > 0.0);
        }
      }
}

static void testEveryTableMovesAcrossItsPositionSweep() {
  for (int t = 0; t < kTableCount; ++t) {
    const double d = distance(tableFrame(t, 0, 0), tableFrame(t, 0, kTableFrames - 1), kTableSize);
    if (d < 0.05) std::fprintf(stderr, "table %s does not sweep (%g)\n", schema::kWavetableNames[t], d);
    CHECK(d >= 0.05);
  }
}

static void testMipLevelsAreBandLimited() {
  for (int t = 0; t < kTableCount; ++t)
    for (int f = 0; f < kTableFrames; f += 7)
      for (int mip = 0; mip < kMipLevels; ++mip) {
        const int limit = kMaxHarmonics >> mip;
        const float* fr = tableFrame(t, mip, f);
        const int len = mipLength(mip);
        // Anything above the limit would alias at the mip's own length; check the bins just above it.
        for (int h = limit + 1; h <= limit + 3; ++h) CHECK(harmonic(fr, len, h % len) < 1e-4);
        // Below the limit a mip carries the same harmonic as mip 0 (the scale is shared).
        for (int h : {1, 2, 3}) {
          if (h > limit) continue;
          const double a0 = harmonic(tableFrame(t, 0, f), kTableSize, h);
          CHECK_ABS(harmonic(fr, len, h), a0, 2e-4);
        }
      }
}

static void testMipChoiceKeepsHarmonicsBelowNyquist() {
  for (float f : {20.0f, 55.0f, 110.0f, 440.0f, 1760.0f, 4186.0f, 12000.0f}) {
    const int mip = mipForFrequency(f, 48000.0f);
    CHECK(mip >= 0 && mip < kMipLevels);
    if (mip < kMipLevels - 1) CHECK(static_cast<float>(kMaxHarmonics >> mip) * f <= 24000.0f);
  }
  CHECK(mipForFrequency(20.0f, 48000.0f) == 0);
  CHECK(mipForFrequency(4186.0f, 48000.0f) > mipForFrequency(440.0f, 48000.0f));
}

static void testBasicShapesSweepsSineTriangleSawSquare() {
  const int t = index("basic-shapes");
  const float* sine = tableFrame(t, 0, 0);
  CHECK(harmonic(sine, kTableSize, 1) > 0.99);
  CHECK(harmonic(sine, kTableSize, 3) < 1e-3);
  const float* square = tableFrame(t, 0, kTableFrames - 1);
  CHECK_ABS(harmonic(square, kTableSize, 3) / harmonic(square, kTableSize, 1), 1.0 / 3.0, 5e-3);
  CHECK(harmonic(square, kTableSize, 2) < 1e-3);
  const float* saw = tableFrame(t, 0, 16);  // 50 % is approximately a saw
  CHECK_ABS(harmonic(saw, kTableSize, 2) / harmonic(saw, kTableSize, 1), 0.5, 0.05);
}

static void testDocumentedEndpointsOfOtherTables() {
  // harmonics: fundamental only -> full spectrum.
  const int hs = index("harmonics");
  CHECK(harmonic(tableFrame(hs, 0, 0), kTableSize, 2) < 1e-3);
  CHECK(harmonic(tableFrame(hs, 0, kTableFrames - 1), kTableSize, 20) > 0.02);
  // hollow: odd harmonics only.
  const int ho = index("hollow");
  for (int f : {0, 15, 31}) CHECK(harmonic(tableFrame(ho, 0, f), kTableSize, 2) < 1e-3);
  // pulse-width: starts as a square (no even harmonics), ends narrow (even harmonics present).
  const int pw = index("pulse-width");
  CHECK(harmonic(tableFrame(pw, 0, 0), kTableSize, 2) < 1e-3);
  CHECK(harmonic(tableFrame(pw, 0, kTableFrames - 1), kTableSize, 2) > 0.05);
  // sine-fold: starts as a sine.
  CHECK(harmonic(tableFrame(index("sine-fold"), 0, 0), kTableSize, 1) > 0.97);
  // airy: weak fundamental.
  CHECK(harmonic(tableFrame(index("airy"), 0, 8), kTableSize, 1) < 0.25);
  // sub: strong fundamental, then the octave.
  const float* sub = tableFrame(index("sub"), 0, 0);
  CHECK(harmonic(sub, kTableSize, 1) > 0.6);
  CHECK(harmonic(sub, kTableSize, 2) > harmonic(sub, kTableSize, 3));
  // spectral-swell: the fundamental is the last partial to arrive.
  const int sw = index("spectral-swell");
  CHECK(harmonic(tableFrame(sw, 0, 0), kTableSize, 1) < 1e-3);
  CHECK(harmonic(tableFrame(sw, 0, kTableFrames - 1), kTableSize, 1) > 0.05);
}

static void testGenerationIsDeterministic() {
  static float copy[kTableSize];
  const int t = index("chaos");
  for (int n = 0; n < kTableSize; ++n) copy[n] = tableFrame(t, 0, 10)[n];
  generateWavetables();
  CHECK(distance(copy, tableFrame(t, 0, 10), kTableSize) == 0.0);
}

int main() {
  testGenerationTimeIsMeasured();
  testThereAre32TablesOf32FramesOf2048Samples();
  testEveryFrameIsNormalizedAndFinite();
  testEveryTableMovesAcrossItsPositionSweep();
  testMipLevelsAreBandLimited();
  testMipChoiceKeepsHarmonicsBelowNyquist();
  testBasicShapesSweepsSineTriangleSawSquare();
  testDocumentedEndpointsOfOtherTables();
  testGenerationIsDeterministic();
  return finish();
}
