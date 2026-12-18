// Loudness and true-peak measurement for the render tool. Offline only: the core never includes this.
// Integrated loudness per ITU-R BS.1770-4 (K-weighting, 400 ms blocks with 75 % overlap, absolute gate -70 LUFS,
// relative gate -10 LU); true peak by 4x oversampling (BS.1770-4 Annex 2).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <limits>
#include <vector>

namespace llmsynth::render {

// A stereo signal at a sample rate: what the render produces and the measurements read.
struct Audio {
  std::vector<float> left, right;
  double sampleRate = 48000.0;
};

inline constexpr double kNegInf = -std::numeric_limits<double>::infinity();
inline constexpr double kPi = 3.14159265358979323846;

namespace detail {

struct Biquad {
  double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  double z1 = 0, z2 = 0;
  double process(double x) {  // transposed direct form II
    const double y = b0 * x + z1;
    z1 = b1 * x - a1 * y + z2;
    z2 = b2 * x - a2 * y;
    return y;
  }
};

// The two K-weighting stages, derived for any sample rate by the bilinear transform of the analog prototypes
// whose 48 kHz coefficients are tabulated in BS.1770 (the same parameters libebur128 uses).
inline Biquad kShelf(double fs) {
  const double f0 = 1681.974450955533, g = 3.999843853973347, q = 0.7071752369554196;
  const double k = std::tan(kPi * f0 / fs);
  const double vh = std::pow(10.0, g / 20.0);
  const double vb = std::pow(vh, 0.4996667741545416);
  const double a0 = 1.0 + k / q + k * k;
  Biquad f;
  f.b0 = (vh + vb * k / q + k * k) / a0;
  f.b1 = 2.0 * (k * k - vh) / a0;
  f.b2 = (vh - vb * k / q + k * k) / a0;
  f.a1 = 2.0 * (k * k - 1.0) / a0;
  f.a2 = (1.0 - k / q + k * k) / a0;
  return f;
}

inline Biquad kHighPass(double fs) {
  const double f0 = 38.13547087602444, q = 0.5003270373238773;
  const double k = std::tan(kPi * f0 / fs);
  const double a0 = 1.0 + k / q + k * k;
  Biquad f;
  f.b0 = 1.0;
  f.b1 = -2.0;
  f.b2 = 1.0;
  f.a1 = 2.0 * (k * k - 1.0) / a0;
  f.a2 = (1.0 - k / q + k * k) / a0;
  return f;
}

inline double blockLoudness(double meanSquareSum) { return -0.691 + 10.0 * std::log10(meanSquareSum); }

}  // namespace detail

// Integrated loudness in LUFS of a stereo signal (channel weights 1, 1). Returns -infinity when there is nothing to
// measure: no samples, fewer than one 400 ms block, or every block below the -70 LUFS absolute gate.
inline double integratedLoudness(const Audio& audio) {
  const size_t frames = std::min(audio.left.size(), audio.right.size());
  const double sampleRate = audio.sampleRate;
  if (frames == 0 || !(sampleRate > 0)) return kNegInf;
  const size_t block = static_cast<size_t>(std::llround(0.4 * sampleRate));
  const size_t step = static_cast<size_t>(std::llround(0.1 * sampleRate));
  if (frames < block) return kNegInf;

  // Squared K-weighted samples, summed over the channels, then block means via a running prefix sum.
  std::vector<double> prefix(frames + 1, 0.0);
  detail::Biquad shelfL = detail::kShelf(sampleRate), shelfR = shelfL;
  detail::Biquad hpL = detail::kHighPass(sampleRate), hpR = hpL;
  for (size_t i = 0; i < frames; ++i) {
    const double l = hpL.process(shelfL.process(audio.left[i]));
    const double r = hpR.process(shelfR.process(audio.right[i]));
    prefix[i + 1] = prefix[i] + l * l + r * r;
  }

  std::vector<double> power;  // mean square sum (both channels) per 400 ms block
  for (size_t start = 0; start + block <= frames; start += step)
    power.push_back((prefix[start + block] - prefix[start]) / static_cast<double>(block));

  auto gatedMean = [&](double thresholdLufs, double* count) {
    double sum = 0.0;
    size_t n = 0;
    for (const double p : power) {
      if (p > 0.0 && detail::blockLoudness(p) > thresholdLufs) {
        sum += p;
        ++n;
      }
    }
    *count = static_cast<double>(n);
    return n ? sum / static_cast<double>(n) : 0.0;
  };

  double n = 0;
  const double absMean = gatedMean(-70.0, &n);
  if (n == 0) return kNegInf;
  const double relThreshold = detail::blockLoudness(absMean) - 10.0;
  const double relMean = gatedMean(relThreshold, &n);
  if (n == 0) return kNegInf;
  return detail::blockLoudness(relMean);
}

// True peak in dBTP over both channels: 4x oversampling with a 48-tap windowed-sinc polyphase filter, its centre
// tap on a sample (tap 24), so phase 0 reproduces the input samples exactly (delayed by 6) and the other phases
// interpolate between them. The filter is run on past the end of the signal so a peak in the last samples counts.
// Returns -infinity for digital silence.
inline double truePeakDbtp(const Audio& audio) {
  constexpr int kPhases = 4, kTapsPerPhase = 12, kTaps = kPhases * kTapsPerPhase, kCentre = kTaps / 2;
  static const std::vector<double> taps = [] {
    auto bessel0 = [](double x) {
      double sum = 1.0, term = 1.0;
      for (int k = 1; k < 40; ++k) {
        term *= (x / (2.0 * k)) * (x / (2.0 * k));
        sum += term;
      }
      return sum;
    };
    const double beta = 8.0;
    std::vector<double> h(kTaps);
    for (int n = 0; n < kTaps; ++n) {
      const double x = static_cast<double>(n - kCentre) / kPhases;  // distance from the centre, in input samples
      const double sinc = std::fabs(x) < 1e-12 ? 1.0 : std::sin(kPi * x) / (kPi * x);
      const double r = static_cast<double>(n - kCentre) / kCentre;
      h[n] = sinc * bessel0(beta * std::sqrt(1.0 - r * r)) / bessel0(beta);
    }
    // Phase 0 is exactly the identity (sinc is zero at the other integers). The others get unity gain at DC.
    for (int p = 1; p < kPhases; ++p) {
      double sum = 0.0;
      for (int j = 0; j < kTapsPerPhase; ++j) sum += h[static_cast<size_t>(j * kPhases + p)];
      for (int j = 0; j < kTapsPerPhase; ++j) h[static_cast<size_t>(j * kPhases + p)] /= sum;
    }
    for (int j = 0; j < kTapsPerPhase; ++j)
      if (j * kPhases != kCentre) h[static_cast<size_t>(j * kPhases)] = 0.0;
    h[kCentre] = 1.0;
    return h;
  }();

  double peak = 0.0;
  auto scan = [&](const std::vector<float>& x) {
    const size_t frames = x.size();
    for (size_t i = 0; i < frames + kTapsPerPhase - 1; ++i) {  // past the end: flush the filter
      for (int p = 0; p < kPhases; ++p) {
        double acc = 0.0;
        for (int j = 0; j < kTapsPerPhase; ++j) {
          if (i < static_cast<size_t>(j) || i - static_cast<size_t>(j) >= frames) continue;
          acc += taps[static_cast<size_t>(j * kPhases + p)] * x[i - static_cast<size_t>(j)];
        }
        peak = std::fmax(peak, std::fabs(acc));
      }
    }
  };
  scan(audio.left);
  scan(audio.right);
  return peak > 0.0 ? 20.0 * std::log10(peak) : kNegInf;
}

}  // namespace llmsynth::render
