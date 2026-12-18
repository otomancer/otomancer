// Offline rendering through the core's C ABI, and the render checks. Native only.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "event_script.h"
#include "llm_synth.h"
#include "loudness.h"

namespace llmsynth::render {

struct Audio {
  std::vector<float> left, right;
  double sampleRate = 48000.0;
};

inline constexpr int kRenderBlock = 128;           // frames per llm_process call; events split blocks
inline constexpr double kTailSilenceDbfs = -90.0;  // the tail ends when the signal stays below this ...
inline constexpr double kTailSilenceWindow = 0.01; // ... for this many seconds,
inline constexpr double kTailMaxSeconds = 6.0;     // or at this length after the last event, whichever comes first
inline constexpr double kMaxSignalSeconds = 600.0;

// Renders `script` with the Patch blob (the generated flat layout) at `sampleRate`, then the tail. `seed` is the
// seed of the run; the core has no random source yet (Drift, Pattern probability and noise arrive in later
// tickets), so it does not change the output today. The core is a single static instance: not thread-safe.
inline bool renderPatch(const void* blob, size_t blobSize, const Script& script, double sampleRate, uint32_t seed,
                        Audio* out, std::string* error) {
  (void)seed;
  llm_init(static_cast<float>(sampleRate));
  if (static_cast<int>(blobSize) != llm_patch_size()) {
    *error = "Patch blob is " + std::to_string(blobSize) + " bytes, the core expects " + std::to_string(llm_patch_size());
    return false;
  }
  std::memcpy(llm_patch_buffer(0), blob, blobSize);
  if (const int rc = llm_load_patch(0); rc != 0) {
    *error = "the core rejected the Patch (code " + std::to_string(rc) + ")";
    return false;
  }
  llm_all_notes_off();

  Audio a;
  a.sampleRate = sampleRate;
  uint64_t lastEvent = 0;
  for (const Event& e : script.events) lastEvent = std::max(lastEvent, e.frame);
  const uint64_t tailStart = std::max(lastEvent, script.untilFrame);
  const uint64_t cap = static_cast<uint64_t>(kMaxSignalSeconds * sampleRate);
  if (tailStart > cap) {
    *error = "the signal is longer than the " + std::to_string(static_cast<int>(kMaxSignalSeconds)) + " s limit";
    return false;
  }
  const uint64_t end = tailStart + static_cast<uint64_t>(kTailMaxSeconds * sampleRate);
  const double threshold = std::pow(10.0, kTailSilenceDbfs / 20.0);
  const uint64_t window = static_cast<uint64_t>(kTailSilenceWindow * sampleRate);

  float l[kRenderBlock], r[kRenderBlock];
  size_t next = 0;
  uint64_t frame = 0, quiet = 0;
  while (frame < end) {
    while (next < script.events.size() && script.events[next].frame <= frame) {
      const Event& e = script.events[next++];
      if (e.kind == Event::On) llm_note_on(e.note, e.velocity);
      else llm_note_off(e.note);
    }
    uint64_t n = std::min<uint64_t>(kRenderBlock, end - frame);
    if (next < script.events.size()) n = std::min<uint64_t>(n, script.events[next].frame - frame);
    llm_process(l, r, static_cast<int>(n));
    for (uint64_t i = 0; i < n; ++i) {
      a.left.push_back(l[i]);
      a.right.push_back(r[i]);
      const bool low = std::fabs(l[i]) <= threshold && std::fabs(r[i]) <= threshold;  // NaN is not low
      quiet = low ? quiet + 1 : 0;
    }
    frame += n;
    if (frame >= tailStart && quiet >= window) break;
  }
  *out = std::move(a);
  return true;
}

struct Report {
  double lufs = kNegInf;           // integrated, BS.1770; -infinity when nothing is measurable
  double truePeakDbtp = kNegInf;
  uint64_t nonFinite = 0;          // NaN or infinite samples
  bool nonSilent = false;          // integrated loudness >= -60 LUFS
  double seconds = 0.0;
  uint64_t frames = 0;
};

inline Report analyze(const Audio& a) {
  Report r;
  r.frames = a.left.size();
  r.seconds = static_cast<double>(r.frames) / a.sampleRate;
  std::vector<float> l = a.left, rr = a.right;  // measured with non-finite samples replaced by 0
  for (std::vector<float>* ch : {&l, &rr})
    for (float& v : *ch)
      if (!std::isfinite(v)) {
        ++r.nonFinite;
        v = 0.0f;
      }
  r.lufs = integratedLoudness(l.data(), rr.data(), l.size(), a.sampleRate);
  r.truePeakDbtp = truePeakDbtp(l.data(), rr.data(), l.size());
  r.nonSilent = r.lufs >= -60.0;
  return r;
}

struct Expectation {
  bool checkLoudness = false;  // also require the integrated loudness to be targetLufs +- toleranceLu (inclusive)
  double targetLufs = -18.0;
  double toleranceLu = 1.0;
};

// The failed checks, as human-readable lines; empty when the render passes.
inline std::vector<std::string> checkReport(const Report& r, const Expectation& e) {
  std::vector<std::string> failures;
  char buf[160];
  if (r.nonFinite > 0) {
    std::snprintf(buf, sizeof(buf), "%llu non-finite sample(s)", static_cast<unsigned long long>(r.nonFinite));
    failures.push_back(buf);
  }
  if (!r.nonSilent) failures.push_back("silent: integrated loudness below -60 LUFS");
  if (r.truePeakDbtp > 0.0) {
    std::snprintf(buf, sizeof(buf), "clipping: true peak %.2f dBTP is above 0", r.truePeakDbtp);
    failures.push_back(buf);
  }
  if (e.checkLoudness && r.nonSilent && std::fabs(r.lufs - e.targetLufs) > e.toleranceLu) {
    std::snprintf(buf, sizeof(buf), "loudness %.2f LUFS is outside %.1f +- %.1f", r.lufs, e.targetLufs, e.toleranceLu);
    failures.push_back(buf);
  }
  return failures;
}

}  // namespace llmsynth::render
