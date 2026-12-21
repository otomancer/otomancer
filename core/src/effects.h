// The global effects chain, in fixed order: Drive -> Chorus -> Delay -> Reverb -> Tone, then the output limiter.
// Fixed storage, no heap. Written in-house (no DaisySP module is adopted for the effects).
#pragma once
#include <cstdint>

#include "config.h"

namespace llmsynth {

// The fx.* parameters in the units of docs/patch-schema.md (percentages 0-100, ms, s, Hz, dB). The delay time is
// already resolved: see delayTimeMs. The defaults are the schema defaults.
struct FxParams {
  float driveAmount = 0.0f;
  float driveMix = 100.0f;
  float chorusRate = 0.5f;
  float chorusDepth = 40.0f;
  float chorusMix = 0.0f;
  float delayTimeMs = 375.0f;
  float delayFeedback = 35.0f;
  float delayDamping = 30.0f;
  bool delayPingPong = true;
  float delayMix = 0.0f;
  float reverbSize = 50.0f;
  float reverbDecay = 2.5f;
  float reverbDamping = 40.0f;
  float reverbPreDelay = 10.0f;
  float reverbMix = 0.0f;
  float toneTilt = 0.0f;
};

inline constexpr float kMaxDelayMs = 2000.0f;

// The echo time: `timeMs` when not synced, else the division (index into the Divisions list of the schema; only
// 1/32 ... 1/2, indices 0-10) at the Patch tempo in BPM, capped at kMaxDelayMs at slow tempos.
float delayTimeMs(bool sync, float timeMs, int division, float tempoBpm);

namespace fxdetail {
inline constexpr int kDelayLen = 524288;      // 2000 ms at the highest sample rate (192 kHz), rounded up to a power of two
inline constexpr int kChorusLen = 4096;
inline constexpr int kReverbLineLen = 32768;  // the longest line at 192 kHz and size 100 %: about 17,900 samples
inline constexpr int kPreDelayLen = 65536;    // 250 ms at 192 kHz
inline constexpr int kLimiterLen = 512;       // lookahead ring (a power of two above the longest lookahead: 288 samples at 192 kHz)
// The fixed buffers must hold the longest times at the highest sample rate (the limiter lookahead is 1.5 ms).
static_assert(kDelayLen >= static_cast<int>(kMaxDelayMs * 0.001f * kMaxSampleRate) + 4, "delay line too short for kMaxSampleRate");
static_assert(kPreDelayLen >= static_cast<int>(0.25f * kMaxSampleRate) + 4, "reverb pre-delay too short for kMaxSampleRate");
static_assert(kLimiterLen >= static_cast<int>(0.0015f * kMaxSampleRate) + 9, "limiter ring too short for kMaxSampleRate");
static_assert(kReverbLineLen >= static_cast<int>(2713.0f * (kMaxSampleRate / 48000.0f) * 1.65f) + 100, "reverb line too short for kMaxSampleRate");
}  // namespace fxdetail

class Effects {
 public:
  void init(float sampleRate);  // clears all state
  // Processes `frames` stereo samples in place: the chain, then the limiter, which keeps every output sample within
  // [-1, 1] (non-finite input is silenced).
  void process(const FxParams& params, float* left, float* right, int frames);
  // Delay of the limiter's lookahead, in samples.
  int latencySamples() const { return lookahead_ - 1; }

 private:
  struct Ramp {
    float cur = 0.0f, step = 0.0f, target = 0.0f;
    void set(float t, int n, bool snap) {
      target = t;
      if (snap) cur = t;
      step = (t - cur) / static_cast<float>(n);
    }
    float next() { return cur += step; }
    void end() { cur = target; }
  };

  void processChunk(const FxParams& p, float* left, float* right, int n);
  float tickLimiter(float inL, float inR, float& outR);

  float sampleRate_ = 48000.0f;
  bool primed_ = false;

  // Drive
  Ramp driveGain_, driveMix_;
  // Chorus
  Ramp chorusDepth_, chorusDry_, chorusWet_;
  float chorusPhase_ = 0.0f;
  int chorusW_ = 0;
  float chorus_[2][fxdetail::kChorusLen];
  // Delay
  Ramp delayDry_, delayWet_, delayFeedback_;
  float delayCur_ = 0.0f;  // smoothed delay time in samples
  float delayLp_[2] = {0.0f, 0.0f};
  int delayW_ = 0;
  float delay_[2][fxdetail::kDelayLen];
  // Reverb
  Ramp reverbDry_, reverbWet_;
  float reverbSize_ = 1.0f;       // smoothed size factor
  float reverbPre_ = 0.0f;        // smoothed pre-delay in samples
  float reverbLp_[kReverbLines];
  float reverbPhase_[kReverbLines];
  int reverbW_ = 0;
  int preW_ = 0;
  float reverbPreBuf_[fxdetail::kPreDelayLen];
  float reverbLine_[kReverbLines][fxdetail::kReverbLineLen];
  // Tone
  Ramp toneLow_, toneHigh_;
  float toneState_[2] = {0.0f, 0.0f};
  // Limiter
  int lookahead_ = 72;
  uint32_t limN_ = 0;
  int limW_ = 0;
  int limSlot_ = 0;  // position in limRing_, which holds the last `lookahead_` gains
  float limIn_[2][fxdetail::kLimiterLen];
  float limMinVal_[fxdetail::kLimiterLen];
  uint32_t limMinIdx_[fxdetail::kLimiterLen];
  int limMinHead_ = 0, limMinCount_ = 0;
  float limPrev_ = 1.0f;
  float limRing_[fxdetail::kLimiterLen];
  float limSum_ = 0.0f;
};

}  // namespace llmsynth
