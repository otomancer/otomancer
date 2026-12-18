#include "effects.h"

#include <cmath>
#include <cstring>

namespace llmsynth {

namespace {

constexpr float kTwoPi = 6.2831853f;
constexpr float kHalfPi = 1.5707963f;

// Beats (quarter notes) of the Divisions 1/32 ... 1/2 of docs/patch-schema.md, in schema order.
constexpr float kDivisionBeats[11] = {0.125f, 1.0f / 6.0f, 0.25f, 0.375f, 1.0f / 3.0f, 0.5f, 0.75f, 2.0f / 3.0f, 1.0f, 1.5f, 2.0f};

constexpr float kLimiterCeiling = 0.8912509f;  // -1 dBFS: headroom for the inter-sample peaks of the decoder
constexpr float kLimiterLookaheadSeconds = 0.0015f;
constexpr float kLimiterReleaseSeconds = 0.1f;
constexpr float kInputClamp = 64.0f;  // a sane bound for the summed voices; keeps the feedback paths finite

// One-pole coefficient for a corner frequency (Hz).
float poleCoef(float hz, float sampleRate) { return 1.0f - std::exp(-kTwoPi * hz / sampleRate); }

// Damping 0-100 % to a low-pass coefficient: 0 % is 40 kHz (transparent below Nyquist), 100 % is 800 Hz.
float dampingCoef(float damping, float sampleRate) {
  return poleCoef(40000.0f * std::pow(0.02f, damping * 0.01f), sampleRate);
}

// A cheap sine of a phase in turns (0..1): a parabola refined once, within 0.1 % of the true sine.
float fastSin(float turns) {
  float x = turns - std::floor(turns);  // 0..1
  x = x * 2.0f - 1.0f;                  // -1..1, one period
  float y = 4.0f * x * (1.0f - (x < 0.0f ? -x : x));
  y = 0.225f * (y * (y < 0.0f ? -y : y) - y) + y;
  return -y;
}

// The sample `delay` samples before the write position `w` (linear interpolation, `mask` + 1 a power of two).
float readAt(const float* buf, int mask, int w, float delay) {
  const float pos = static_cast<float>(w + mask + 1) - delay;
  const int i = static_cast<int>(pos);
  const float f = pos - static_cast<float>(i);
  const float a = buf[i & mask];
  const float b = buf[(i + 1) & mask];
  return a + (b - a) * f;
}

float flush(float v) { return (v < 1e-15f && v > -1e-15f) ? 0.0f : v; }

float sanitize(float v) {
  if (!(v == v)) return 0.0f;
  return v < -kInputClamp ? -kInputClamp : (v > kInputClamp ? kInputClamp : v);
}

// The FDN reverb: line lengths in samples at 48 kHz and size 50 %, mutually prime, ~23-57 ms. The 4-line option uses
// every other one.
constexpr int kReverbBase[8] = {1087, 1283, 1481, 1637, 1873, 2143, 2423, 2713};
constexpr float kReverbInject[8] = {1.0f, 1.0f, -1.0f, 1.0f, -1.0f, -1.0f, 1.0f, -1.0f};
constexpr float kReverbModDepthSeconds = 0.00025f;  // delay modulation of each line, breaks up metallic ringing
// +10 dB over unity: at mix 100 % and the default size and decay, steady noise comes out about 6 dB below the input.
constexpr float kReverbOutputTrim = 1.6f;

}  // namespace

float delayTimeMs(bool sync, float timeMs, int division, float tempoBpm) {
  if (!sync) return timeMs;
  const int d = division < 0 ? 0 : (division > 10 ? 10 : division);
  const float bpm = tempoBpm < 1.0f ? 1.0f : tempoBpm;
  const float ms = kDivisionBeats[d] * 60000.0f / bpm;
  return ms > kMaxDelayMs ? kMaxDelayMs : ms;
}

void Effects::init(float sampleRate) {
  // Clears every buffer and state in place (a temporary Effects{} would put about 3 MB on the stack). All the
  // members are plain numbers and arrays, for which zero is the initial state except where set below.
  std::memset(static_cast<void*>(this), 0, sizeof(*this));
  sampleRate_ = sampleRate;
  limPrev_ = 1.0f;
  lookahead_ = static_cast<int>(kLimiterLookaheadSeconds * sampleRate + 0.5f);
  if (lookahead_ < 2) lookahead_ = 2;
  if (lookahead_ > fxdetail::kLimiterLen - 8) lookahead_ = fxdetail::kLimiterLen - 8;
  for (int i = 0; i < fxdetail::kLimiterLen; ++i) limRing_[i] = 1.0f;
  limSum_ = static_cast<float>(lookahead_);
  for (int i = 0; i < kReverbLines; ++i) reverbPhase_[i] = static_cast<float>(i) / static_cast<float>(kReverbLines);
}

void Effects::process(const FxParams& p, float* left, float* right, int frames) {
  for (int done = 0; done < frames;) {
    const int n = frames - done < kControlInterval ? frames - done : kControlInterval;
    processChunk(p, left + done, right + done, n);
    done += n;
  }
}

void Effects::processChunk(const FxParams& p, float* left, float* right, int n) {
  const bool snap = !primed_;
  primed_ = true;
  const float sr = sampleRate_;
  auto clamp01 = [](float v) { return v < 0.0f ? 0.0f : (v > 1.0f ? 1.0f : v); };

  // ---- Control-rate targets -----------------------------------------------------------------------------------
  // Drive: 0-30 dB of gain; amount 0 leaves the signal untouched whatever the mix.
  const float amount = clamp01(p.driveAmount * 0.01f);
  driveGain_.set(std::pow(10.0f, 1.5f * amount), n, snap);
  driveMix_.set(amount > 0.0f ? clamp01(p.driveMix * 0.01f) : 0.0f, n, snap);

  // Equal-power dry/wet gains: cos and sin of a quarter turn.
  auto equalPower = [&](float mixPercent, Ramp& dry, Ramp& wet) {
    const float a = clamp01(mixPercent * 0.01f) * kHalfPi;
    dry.set(std::cos(a), n, snap);
    wet.set(std::sin(a), n, snap);
  };
  chorusDepth_.set(clamp01(p.chorusDepth * 0.01f), n, snap);
  equalPower(p.chorusMix, chorusDry_, chorusWet_);
  const float chorusInc = p.chorusRate / sr;

  float delaySamples = p.delayTimeMs * 0.001f * sr;
  const float delayMax = static_cast<float>(fxdetail::kDelayLen - 4);
  delaySamples = delaySamples < 1.0f ? 1.0f : (delaySamples > delayMax ? delayMax : delaySamples);
  if (snap) delayCur_ = delaySamples;
  delayFeedback_.set(p.delayFeedback * 0.01f, n, snap);
  equalPower(p.delayMix, delayDry_, delayWet_);
  const float delayDamp = dampingCoef(p.delayDamping, sr);
  const float delayGlide = poleCoef(4.0f, sr);

  equalPower(p.reverbMix, reverbDry_, reverbWet_);
  const float sizeTarget = 0.35f + 1.3f * clamp01(p.reverbSize * 0.01f);  // 50 % is the table's lengths
  if (snap) reverbSize_ = sizeTarget;
  float preTarget = p.reverbPreDelay * 0.001f * sr;
  const float preMax = static_cast<float>(fxdetail::kPreDelayLen - 4);
  preTarget = preTarget > preMax ? preMax : preTarget;
  if (snap) reverbPre_ = preTarget;
  const float reverbDamp = dampingCoef(p.reverbDamping, sr);
  const float rateScale = sr / 48000.0f;
  const float sizeGlide = poleCoef(2.0f, sr);
  const float decay = p.reverbDecay < 0.05f ? 0.05f : p.reverbDecay;
  // Per-line gain for the decay: -60 dB after `decay` seconds, from the length each line will have.
  float lineGain[kReverbLines];
  constexpr int stride = 8 / kReverbLines;
  for (int i = 0; i < kReverbLines; ++i) {
    const float lenSeconds = static_cast<float>(kReverbBase[i * stride]) * rateScale * sizeTarget / sr;
    lineGain[i] = std::exp(-6.9077553f * lenSeconds / decay);
  }
  const float modDepth = kReverbModDepthSeconds * sr;
  float modInc[kReverbLines];
  for (int i = 0; i < kReverbLines; ++i) modInc[i] = (0.11f + 0.037f * static_cast<float>(i)) / sr;

  // Tone: a low band at -tilt dB and a high band at +tilt dB around a one-pole split at 1 kHz.
  const float tilt = p.toneTilt;
  toneLow_.set(std::pow(10.0f, -tilt / 20.0f) - 1.0f, n, snap);   // stored as the gain minus one: 0 is exact bypass
  toneHigh_.set(std::pow(10.0f, tilt / 20.0f) - 1.0f, n, snap);
  const float toneG = std::tan(3.14159265f * 1000.0f / sr);
  const float toneA = toneG / (1.0f + toneG);  // trapezoidal one-pole low-pass: accurate up to Nyquist

  // ---- Per sample ---------------------------------------------------------------------------------------------
  constexpr int cMask = fxdetail::kChorusLen - 1;
  constexpr int dMask = fxdetail::kDelayLen - 1;
  constexpr int lMask = fxdetail::kReverbLineLen - 1;
  constexpr int pMask = fxdetail::kPreDelayLen - 1;
  for (int s = 0; s < n; ++s) {
    float l = sanitize(left[s]), r = sanitize(right[s]);

    // Drive: a tanh saturator, level-compensated by the square root of its gain.
    {
      const float g = driveGain_.next();
      const float m = driveMix_.next();
      if (m > 0.0f) {
        const float comp = 1.0f / std::sqrt(g);
        const float wl = std::tanh(l * g) * comp, wr = std::tanh(r * g) * comp;
        l += m * (wl - l);
        r += m * (wr - r);
      }
    }

    // Chorus: two modulated taps per channel, a quarter period apart between the channels.
    {
      chorus_[0][chorusW_] = l;
      chorus_[1][chorusW_] = r;
      const float depth = chorusDepth_.next();
      const float centre = 0.010f * sr, swing = depth * 0.005f * sr;
      const float p0 = chorusPhase_;
      const float dl0 = centre + swing * fastSin(p0), dl1 = centre + swing * fastSin(p0 + 0.5f);
      const float dr0 = centre + swing * fastSin(p0 + 0.25f), dr1 = centre + swing * fastSin(p0 + 0.75f);
      const float wl = (readAt(chorus_[0], cMask, chorusW_, dl0) + readAt(chorus_[0], cMask, chorusW_, dl1)) * 0.70710678f;
      const float wr = (readAt(chorus_[1], cMask, chorusW_, dr0) + readAt(chorus_[1], cMask, chorusW_, dr1)) * 0.70710678f;
      chorusW_ = (chorusW_ + 1) & cMask;
      chorusPhase_ += chorusInc;
      chorusPhase_ -= std::floor(chorusPhase_);
      const float dry = chorusDry_.next(), wet = chorusWet_.next();
      l = l * dry + wl * wet;
      r = r * dry + wr * wet;
    }

    // Delay: a stereo line with damped feedback; ping-pong feeds the mono input into the left line and crosses the
    // feedback.
    {
      delayCur_ += (delaySamples - delayCur_) * delayGlide;
      const float el = readAt(delay_[0], dMask, delayW_, delayCur_);
      const float er = readAt(delay_[1], dMask, delayW_, delayCur_);
      delayLp_[0] = flush(delayLp_[0] + delayDamp * (el - delayLp_[0]));
      delayLp_[1] = flush(delayLp_[1] + delayDamp * (er - delayLp_[1]));
      const float fb = delayFeedback_.next();
      const float fl = delayLp_[0] * fb, fr = delayLp_[1] * fb;
      if (p.delayPingPong) {
        delay_[0][delayW_] = (l + r) * 0.5f + fr;
        delay_[1][delayW_] = fl;
      } else {
        delay_[0][delayW_] = l + fl;
        delay_[1][delayW_] = r + fr;
      }
      delayW_ = (delayW_ + 1) & dMask;
      const float dry = delayDry_.next(), wet = delayWet_.next();
      l = l * dry + el * wet;
      r = r * dry + er * wet;
    }

    // Reverb: mono pre-delay into an FDN with a Householder feedback matrix; left and right take alternate lines.
    {
      reverbPre_ += (preTarget - reverbPre_) * sizeGlide;
      reverbSize_ += (sizeTarget - reverbSize_) * sizeGlide;
      reverbPreBuf_[preW_] = (l + r) * 0.5f;
      const float in = readAt(reverbPreBuf_, pMask, preW_, reverbPre_);
      preW_ = (preW_ + 1) & pMask;
      float v[kReverbLines];
      float sum = 0.0f, outL = 0.0f, outR = 0.0f;
      for (int i = 0; i < kReverbLines; ++i) {
        const float len = static_cast<float>(kReverbBase[i * stride]) * rateScale * reverbSize_;
        const float mod = modDepth * fastSin(reverbPhase_[i]);
        reverbPhase_[i] += modInc[i];
        reverbPhase_[i] -= std::floor(reverbPhase_[i]);
        const float y = readAt(reverbLine_[i], lMask, reverbW_, len + mod);
        reverbLp_[i] = flush(reverbLp_[i] + reverbDamp * (y - reverbLp_[i]));
        v[i] = reverbLp_[i] * lineGain[i];
        sum += v[i];
        if (i & 1) outR += v[i]; else outL += v[i];
      }
      const float scatter = sum * (2.0f / static_cast<float>(kReverbLines));
      const float inject = in * (1.0f / std::sqrt(static_cast<float>(kReverbLines)));
      for (int i = 0; i < kReverbLines; ++i) reverbLine_[i][reverbW_] = v[i] - scatter + kReverbInject[i * stride] * inject;
      reverbW_ = (reverbW_ + 1) & lMask;
      const float trim = kReverbOutputTrim * std::sqrt(2.0f / static_cast<float>(kReverbLines));
      const float dry = reverbDry_.next(), wet = reverbWet_.next();
      l = l * dry + outL * trim * wet;
      r = r * dry + outR * trim * wet;
    }

    // Tone: out = x + (gh - 1) * high + (gl - 1) * low, so a tilt of 0 is exactly the input.
    {
      const float gl = toneLow_.next(), gh = toneHigh_.next();
      const float vl = toneA * (l - toneState_[0]), vr = toneA * (r - toneState_[1]);
      const float lowL = vl + toneState_[0], lowR = vr + toneState_[1];
      toneState_[0] = lowL + vl;
      toneState_[1] = lowR + vr;
      l = l + gh * (l - lowL) + gl * lowL;
      r = r + gh * (r - lowR) + gl * lowR;
    }

    float outR = 0.0f;
    left[s] = tickLimiter(sanitize(l), sanitize(r), outR);  // an overflowing feedback path cannot reach the output as NaN
    right[s] = outR;
  }
  driveGain_.end(); driveMix_.end();
  chorusDepth_.end(); chorusDry_.end(); chorusWet_.end();
  delayFeedback_.end(); delayDry_.end(); delayWet_.end();
  reverbDry_.end(); reverbWet_.end();
  toneLow_.end(); toneHigh_.end();
}

// A lookahead brick-wall limiter. The gain needed by each input sample is minimum-filtered over the lookahead
// window, released slowly, then averaged over the window, so the gain is already down when the peak leaves the delay
// line and every output sample stays under the ceiling. A final clamp to full scale guards float rounding.
float Effects::tickLimiter(float inL, float inR, float& outR) {
  constexpr int mask = fxdetail::kLimiterLen - 1;
  const int la = lookahead_;
  const float peak = std::fmax(std::fabs(inL), std::fabs(inR));
  const float need = peak > kLimiterCeiling ? kLimiterCeiling / peak : 1.0f;

  // Sliding minimum over the last `la` inputs (a monotonic queue in a ring).
  while (limMinCount_ > 0 && limMinVal_[(limMinHead_ + limMinCount_ - 1) & mask] >= need) --limMinCount_;
  const int tail = (limMinHead_ + limMinCount_) & mask;
  limMinVal_[tail] = need;
  limMinIdx_[tail] = limN_;
  ++limMinCount_;
  while (limN_ - limMinIdx_[limMinHead_] >= static_cast<uint32_t>(la)) {
    limMinHead_ = (limMinHead_ + 1) & mask;
    --limMinCount_;
  }
  const float windowMin = limMinVal_[limMinHead_];

  const float releaseStep = 1.0f / (kLimiterReleaseSeconds * sampleRate_);
  limPrev_ = std::fmin(windowMin, limPrev_ + releaseStep);
  const int slot = limSlot_;
  limSlot_ = (limSlot_ + 1) % la;
  limSum_ += limPrev_ - limRing_[slot];
  limRing_[slot] = limPrev_;
  if (slot == la - 1) {  // resynchronise the running sum once per lap, so rounding never accumulates
    float s = 0.0f;
    for (int i = 0; i < la; ++i) s += limRing_[i];
    limSum_ = s;
  }
  const float gain = limSum_ / static_cast<float>(la);

  limIn_[0][limW_] = inL;
  limIn_[1][limW_] = inR;
  const int rd = (limW_ - (la - 1)) & mask;
  limW_ = (limW_ + 1) & mask;
  ++limN_;
  float yl = limIn_[0][rd] * gain, yr = limIn_[1][rd] * gain;
  yl = yl < -1.0f ? -1.0f : (yl > 1.0f ? 1.0f : yl);
  yr = yr < -1.0f ? -1.0f : (yr > 1.0f ? 1.0f : yr);
  outR = yr;
  return yl;
}

}  // namespace llmsynth
