// BS.1770 loudness and true-peak measurement against reference signals with known answers
// (ITU-R BS.1770-4, EBU Tech 3341: a stereo 1 kHz sine at -23 dBFS reads -23.0 LUFS).
#include <cmath>
#include <vector>

#include "check.h"
#include "loudness.h"

using namespace llmsynth::render;

namespace {
using Stereo = Audio;

// A sine of `dbfs` peak level in the given channels.
void appendSine(Stereo& s, double sampleRate, double freq, double dbfs, double seconds, bool left = true, bool right = true) {
  const double amp = std::pow(10.0, dbfs / 20.0);
  const size_t n = static_cast<size_t>(seconds * sampleRate);
  const size_t start = s.left.size();
  for (size_t i = 0; i < n; ++i) {
    const float v = static_cast<float>(amp * std::sin(2.0 * kPi * freq * static_cast<double>(start + i) / sampleRate));
    s.left.push_back(left ? v : 0.0f);
    s.right.push_back(right ? v : 0.0f);
  }
}

double lufs(Stereo s, double sr) {
  s.sampleRate = sr;
  return integratedLoudness(s);
}
}  // namespace

static void testReferenceSineReadsItsLevel() {
  for (const double sr : {44100.0, 48000.0, 96000.0}) {
    Stereo s;
    appendSine(s, sr, 1000.0, -23.0, 20.0);
    CHECK_ABS(lufs(s, sr), -23.0, 0.1);  // 0.1 LU, the EBU Tech 3341 tolerance
  }
}

static void testChannelsAreSummedInPower() {
  Stereo both, one;
  appendSine(both, 48000.0, 997.0, -20.0, 10.0);
  appendSine(one, 48000.0, 997.0, -20.0, 10.0, true, false);
  CHECK_ABS(lufs(both, 48000.0) - lufs(one, 48000.0), 3.01, 0.05);
}

static void testQuietPassagesAreGatedOut() {
  // 20 s at -23 dBFS then 10 s at -50 dBFS: the quiet part sits below the relative gate (-10 LU). Without gating the
  // result would be about -26 LUFS; the few blocks straddling the change add a deliberate bias well under 0.1 LU.
  Stereo s;
  appendSine(s, 48000.0, 1000.0, -23.0, 20.0);
  appendSine(s, 48000.0, 1000.0, -50.0, 10.0);
  CHECK_ABS(lufs(s, 48000.0), -23.0, 0.1);
}

static void testSilenceAndTooShortSignalsHaveNoLoudness() {
  Stereo silent;
  silent.left.assign(48000 * 3, 0.0f);
  silent.right.assign(48000 * 3, 0.0f);
  CHECK(std::isinf(lufs(silent, 48000.0)) && lufs(silent, 48000.0) < 0);
  Stereo brief;
  appendSine(brief, 48000.0, 1000.0, -10.0, 0.3);  // shorter than one 400 ms block
  CHECK(std::isinf(lufs(brief, 48000.0)) && lufs(brief, 48000.0) < 0);
  CHECK(std::isinf(integratedLoudness(Audio{})));
}

static void testTruePeakSeesBetweenTheSamples() {
  // A sine at fs/4 with a 45 degree phase has every sample at 0.7071: the sample peak is -3 dBFS, the true peak 0 dBTP.
  Stereo s;
  const size_t n = 4800;
  for (size_t i = 0; i < n; ++i) {
    const float v = static_cast<float>(std::sin(2.0 * kPi * 0.25 * static_cast<double>(i) + kPi / 4.0));
    s.left.push_back(v);
    s.right.push_back(0.0f);
  }
  CHECK_ABS(truePeakDbtp(s), 0.0, 0.1);
}

static void testTruePeakOfOrdinarySignals() {
  Stereo s;
  appendSine(s, 48000.0, 1000.0, -6.0, 1.0);
  CHECK_ABS(truePeakDbtp(s), -6.0, 0.1);
  Stereo hot;  // the loudest channel counts
  appendSine(hot, 48000.0, 1000.0, 3.0, 1.0, false, true);
  CHECK_ABS(truePeakDbtp(hot), 3.0, 0.1);
  Stereo zero;
  zero.left.assign(64, 0.0f);
  zero.right.assign(64, 0.0f);
  const double silent = truePeakDbtp(zero);
  CHECK(std::isinf(silent) && silent < 0);
}

static void testTruePeakReproducesTheSamplesExactly() {
  // An isolated sample is its own true peak: the oversampler's phase 0 is the identity, no gain error.
  Stereo s;
  s.left.assign(200, 0.0f);
  s.right.assign(200, 0.0f);
  s.left[100] = 0.5f;
  CHECK_ABS(truePeakDbtp(s), 20.0 * std::log10(0.5), 1e-6);
}

static void testTruePeakCountsTheFilterTail() {
  // The peak sits in the last samples: the filter must be flushed past the end of the signal.
  for (const size_t tailLen : {1u, 2u, 5u}) {
    Stereo s;
    s.left.assign(200, 0.0f);
    s.right.assign(200, 0.0f);
    for (size_t k = 0; k < tailLen; ++k) s.right[200 - 1 - k] = 0.5f;
    const double expected = 20.0 * std::log10(0.5);
    CHECK(truePeakDbtp(s) >= expected - 1e-6);
  }
  // A fs/4 sine, 45 degrees, cut off after a few samples: every sample is 0.7071 and the reconstruction between the
  // last two samples is higher still.
  Stereo e;
  for (size_t i = 0; i < 200; ++i) e.left.push_back(i < 190 ? 0.0f : static_cast<float>(std::sin(2.0 * kPi * 0.25 * static_cast<double>(i) + kPi / 4.0)));
  e.right.assign(200, 0.0f);
  CHECK(truePeakDbtp(e) > -3.0);
}

int main() {
  testTruePeakReproducesTheSamplesExactly();
  testTruePeakCountsTheFilterTail();
  testReferenceSineReadsItsLevel();
  testChannelsAreSummedInPower();
  testQuietPassagesAreGatedOut();
  testSilenceAndTooShortSignalsHaveNoLoudness();
  testTruePeakSeesBetweenTheSamples();
  testTruePeakOfOrdinarySignals();
  return finish();
}
