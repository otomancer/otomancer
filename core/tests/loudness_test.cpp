// BS.1770 loudness and true-peak measurement against reference signals with known answers
// (ITU-R BS.1770-4, EBU Tech 3341: a stereo 1 kHz sine at -23 dBFS reads -23.0 LUFS).
#include <cmath>
#include <vector>

#include "check.h"
#include "loudness.h"

using namespace llmsynth::render;

namespace {
constexpr double kPi = 3.14159265358979323846;

struct Stereo {
  std::vector<float> l, r;
};

// A sine of `dbfs` peak level in the given channels.
void appendSine(Stereo& s, double sampleRate, double freq, double dbfs, double seconds, bool left = true, bool right = true) {
  const double amp = std::pow(10.0, dbfs / 20.0);
  const size_t n = static_cast<size_t>(seconds * sampleRate);
  const size_t start = s.l.size();
  for (size_t i = 0; i < n; ++i) {
    const float v = static_cast<float>(amp * std::sin(2.0 * kPi * freq * static_cast<double>(start + i) / sampleRate));
    s.l.push_back(left ? v : 0.0f);
    s.r.push_back(right ? v : 0.0f);
  }
}

double lufs(const Stereo& s, double sr) { return integratedLoudness(s.l.data(), s.r.data(), s.l.size(), sr); }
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
  silent.l.assign(48000 * 3, 0.0f);
  silent.r.assign(48000 * 3, 0.0f);
  CHECK(std::isinf(lufs(silent, 48000.0)) && lufs(silent, 48000.0) < 0);
  Stereo brief;
  appendSine(brief, 48000.0, 1000.0, -10.0, 0.3);  // shorter than one 400 ms block
  CHECK(std::isinf(lufs(brief, 48000.0)) && lufs(brief, 48000.0) < 0);
  CHECK(std::isinf(integratedLoudness(nullptr, nullptr, 0, 48000.0)));
}

static void testTruePeakSeesBetweenTheSamples() {
  // A sine at fs/4 with a 45 degree phase has every sample at 0.7071: the sample peak is -3 dBFS, the true peak 0 dBTP.
  Stereo s;
  const size_t n = 4800;
  for (size_t i = 0; i < n; ++i) {
    const float v = static_cast<float>(std::sin(2.0 * kPi * 0.25 * static_cast<double>(i) + kPi / 4.0));
    s.l.push_back(v);
    s.r.push_back(0.0f);
  }
  CHECK_ABS(truePeakDbtp(s.l.data(), s.r.data(), n), 0.0, 0.1);
}

static void testTruePeakOfOrdinarySignals() {
  Stereo s;
  appendSine(s, 48000.0, 1000.0, -6.0, 1.0);
  CHECK_ABS(truePeakDbtp(s.l.data(), s.r.data(), s.l.size()), -6.0, 0.1);
  Stereo hot;  // the loudest channel counts
  appendSine(hot, 48000.0, 1000.0, 3.0, 1.0, false, true);
  CHECK_ABS(truePeakDbtp(hot.l.data(), hot.r.data(), hot.l.size()), 3.0, 0.1);
  const float zero[64] = {};
  const double silent = truePeakDbtp(zero, zero, 64);
  CHECK(std::isinf(silent) && silent < 0);
}

int main() {
  testReferenceSineReadsItsLevel();
  testChannelsAreSummedInPower();
  testQuietPassagesAreGatedOut();
  testSilenceAndTooShortSignalsHaveNoLoudness();
  testTruePeakSeesBetweenTheSamples();
  testTruePeakOfOrdinarySignals();
  return finish();
}
