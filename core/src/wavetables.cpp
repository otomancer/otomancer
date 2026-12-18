#include "wavetables.h"

#include <cmath>
#include <cstdint>

namespace llmsynth {

namespace {

constexpr float kPi = 3.14159265358979323846f;
constexpr float kTwoPi = 2.0f * kPi;

// ---------------------------------------------------------------------------------------------------------------
// Storage. A frame holds its mip levels one after the other: mip m starts at 4096 - (4096 >> m) and has 2048 >> m
// samples. 32 x 32 x 4088 floats = 16.7 MB of static storage (no heap).
constexpr int kFrameFloats = 2 * kTableSize - (kTableSize >> (kMipLevels - 1));
constexpr int mipOffset(int mip) { return 2 * kTableSize - ((2 * kTableSize) >> mip); }

float g_tables[kTableCount][kTableFrames][kFrameFloats];
bool g_generated = false;

// ---------------------------------------------------------------------------------------------------------------
// A frame is described by its harmonics: amplitude and phase of harmonic h (1-based) in
//   sum_h amp[h] * sin(2 pi h x + phase[h]).
// Recipes either fill a Harmonics (band-limited by construction) or a time-domain waveform of kTableSize samples,
// which is analysed with a forward FFT and truncated to the first 256 harmonics.
struct Harmonics {
  float amp[kMaxHarmonics + 1];
  float phase[kMaxHarmonics + 1];
};
using SpectralRecipe = void (*)(float t, Harmonics& h);
using WaveRecipe = void (*)(float t, float* wave);

float clamp01(float x) { return x < 0.0f ? 0.0f : (x > 1.0f ? 1.0f : x); }
float lerp(float a, float b, float w) { return a + (b - a) * w; }
float frac(float x) { return x - std::floor(x); }
float gauss(float x, float width) { return std::exp(-0.5f * (x / width) * (x / width)); }

// Deterministic pseudo-random numbers from integer hashing: identical on every target, so the tables are too.
uint32_t hash32(uint32_t x) {
  x ^= x >> 16;
  x *= 0x7feb352dU;
  x ^= x >> 15;
  x *= 0x846ca68bU;
  x ^= x >> 16;
  return x;
}
float random01(uint32_t seed, uint32_t i) {
  return static_cast<float>(hash32(seed * 0x9E3779B1U + i * 0x85EBCA6BU + 0x165667B1U) >> 8) / 16777216.0f;
}

// ----- spectral recipes ----------------------------------------------------------------------------------------

// basic-shapes: sine -> triangle -> saw -> square, saw at the 50 % position.
constexpr int kShapeCount = 4;
constexpr float kShapeAnchor[kShapeCount] = {0.0f, 0.25f, 0.5f, 1.0f};

float shapeAmplitude(int shape, int h) {
  switch (shape) {
    case 0: return h == 1 ? 1.0f : 0.0f;
    case 1: return (h % 2 == 0) ? 0.0f : ((h % 4 == 1) ? 1.0f : -1.0f) / static_cast<float>(h * h);
    case 2: return 1.0f / static_cast<float>(h);
    default: return (h % 2 == 0) ? 0.0f : 1.0f / static_cast<float>(h);
  }
}

void basicShapes(float t, Harmonics& out) {
  int s = 0;
  while (s < kShapeCount - 2 && t > kShapeAnchor[s + 1]) ++s;
  const float w = (t - kShapeAnchor[s]) / (kShapeAnchor[s + 1] - kShapeAnchor[s]);
  for (int h = 1; h <= kMaxHarmonics; ++h) out.amp[h] = lerp(shapeAmplitude(s, h), shapeAmplitude(s + 1, h), w);
}

// pulse-width: square (50 % duty) -> narrow pulse (5 %); a pulse centred on x = 0 has cosine-phase harmonics.
void pulseWidth(float t, Harmonics& out) {
  const float duty = 0.5f - 0.45f * t;
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    out.amp[h] = std::fabs(std::sin(kPi * static_cast<float>(h) * duty)) / static_cast<float>(h);
    out.phase[h] = std::sin(kPi * static_cast<float>(h) * duty) >= 0.0f ? 0.5f * kPi : -0.5f * kPi;
  }
}

// harmonics: fundamental only -> 1/h saw-like spectrum; the cut-off harmonic opens smoothly.
void harmonicsBrightness(float t, Harmonics& out) {
  const float cutoff = 1.0f + t * static_cast<float>(kMaxHarmonics - 1);
  for (int h = 1; h <= kMaxHarmonics; ++h)
    out.amp[h] = clamp01(cutoff - static_cast<float>(h) + 1.0f) / static_cast<float>(h);
}

// hollow: odd harmonics only, from a few to many (clarinet-like).
void hollow(float t, Harmonics& out) {
  const float count = 1.0f + t * 60.0f;  // odd harmonics present
  for (int h = 1; h <= kMaxHarmonics; h += 2) {
    const float index = static_cast<float>((h + 1) / 2);
    out.amp[h] = clamp01(count - index + 1.0f) / static_cast<float>(h);
  }
}

// drawbar: organ registrations (8', 4', 2 2/3', 2', 1 3/5', 1 1/3', 1' on harmonics 1, 2, 3, 4, 5, 6, 8), soft -> full.
void drawbar(float t, Harmonics& out) {
  constexpr int kHarmonic[7] = {1, 2, 3, 4, 5, 6, 8};
  constexpr float kSoft[7] = {1.0f, 0.35f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f};
  constexpr float kFull[7] = {1.0f, 0.9f, 0.8f, 0.7f, 0.5f, 0.6f, 0.45f};
  for (int i = 0; i < 7; ++i) out.amp[kHarmonic[i]] = lerp(kSoft[i], kFull[i], t);
}

// Formants (Hz) of a e i o u, used by vowels, choir and growl.
constexpr float kVowel[5][3] = {{700, 1220, 2600}, {480, 1720, 2520}, {300, 2300, 3000}, {500, 1000, 2400}, {350, 600, 2400}};

// A source of fundamental `f0` shaped by three formants; `position` runs 0..4 through a e i o u.
void formantSpectrum(Harmonics& out, float position, float f0, float tilt) {
  const int v = position >= 4.0f ? 3 : static_cast<int>(position);
  const float w = position - static_cast<float>(v);
  float formant[3];
  for (int k = 0; k < 3; ++k) formant[k] = lerp(kVowel[v][k], kVowel[v + 1][k], w);
  constexpr float kGain[3] = {1.0f, 0.55f, 0.3f};
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    const float freq = static_cast<float>(h) * f0;
    float shape = 0.03f;
    for (int k = 0; k < 3; ++k) shape += kGain[k] * gauss(freq - formant[k], 0.15f * formant[k] + 60.0f);
    out.amp[h] = shape / std::pow(static_cast<float>(h), tilt);
  }
}

void vowels(float t, Harmonics& out) { formantSpectrum(out, t * 4.0f, 110.0f, 1.0f); }

// choir: breathy vocal formants, closed (u) -> open (a): jittered amplitudes, scattered phases, a breath floor.
void choir(float t, Harmonics& out) {
  formantSpectrum(out, (1.0f - t) * 4.0f, 130.0f, 1.0f);
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    out.amp[h] *= 0.6f + 0.8f * random01(11, static_cast<uint32_t>(h));
    out.phase[h] = kTwoPi * random01(12, static_cast<uint32_t>(h));
    if (h > 8 && h < 120) out.amp[h] += 0.05f * random01(13, static_cast<uint32_t>(h)) / std::sqrt(static_cast<float>(h));
  }
}

void softPad(float t, Harmonics& out) {
  const float reach = 2.0f + 10.0f * t;
  for (int h = 1; h <= kMaxHarmonics; ++h)
    out.amp[h] = std::exp(-static_cast<float>(h) / reach) / std::pow(static_cast<float>(h), 1.2f);
}

// strings: a saw-like spectrum under a gentle second-order roll-off with a body resonance, mellow -> bright.
void strings(float t, Harmonics& out) {
  const float corner = 4.0f + 60.0f * t;
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    const float x = static_cast<float>(h) / corner;
    out.amp[h] = (1.0f / static_cast<float>(h)) / (1.0f + x * x) * (1.0f + 0.5f * gauss(static_cast<float>(h) - 3.0f, 1.5f));
  }
}

void brass(float t, Harmonics& out) {
  const float centre = 4.0f + 6.0f * t;
  const float slope = lerp(1.6f, 0.7f, t);
  for (int h = 1; h <= kMaxHarmonics; ++h)
    out.amp[h] = (1.0f + 3.0f * t * gauss(static_cast<float>(h) - centre, 2.5f)) / std::pow(static_cast<float>(h), slope);
}

// reed: odd harmonics strong, even ones weaker, and a growing buzz.
void reed(float t, Harmonics& out) {
  const float slope = lerp(1.7f, 0.9f, t);
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    const float side = (h % 2 == 1) ? 1.0f : lerp(0.15f, 0.55f, t);
    out.amp[h] = side * (1.0f + 1.5f * gauss(static_cast<float>(h) - 6.0f, 3.0f)) / std::pow(static_cast<float>(h), slope);
  }
}

void pluck(float t, Harmonics& out) {
  const float reach = 120.0f * (1.0f - t) * (1.0f - t) + 2.0f;
  for (int h = 1; h <= kMaxHarmonics; ++h) out.amp[h] = std::exp(-static_cast<float>(h) / reach) / static_cast<float>(h);
}

// glass: a fixed sparse selection of partials whose centre moves up, clear -> icy.
void glass(float t, Harmonics& out) {
  const float centre = 5.0f + 70.0f * t;
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    const bool picked = random01(21, static_cast<uint32_t>(h)) < 0.22f;
    out.amp[h] = (picked ? 1.0f : 0.0f) * gauss(static_cast<float>(h) - centre, 8.0f + 0.1f * centre);
  }
  out.amp[1] += 0.35f * (1.0f - t);
}

// bell: a bell's partial set mapped to integer harmonics; a harder strike brings more of the upper ones.
void bell(float t, Harmonics& out) {
  constexpr int kPartial[10] = {2, 3, 4, 5, 7, 9, 11, 14, 17, 21};
  out.amp[1] = 0.5f;
  for (int i = 0; i < 10; ++i)
    out.amp[kPartial[i]] = std::exp(-static_cast<float>(i) * (1.4f - 1.1f * t)) * (0.7f + 0.3f * random01(31, static_cast<uint32_t>(i)));
}

// chime: bright partials only, sparse -> dense.
void chime(float t, Harmonics& out) {
  const float density = 0.06f + 0.6f * t;
  for (int h = 8; h <= 140; ++h)
    if (random01(41, static_cast<uint32_t>(h)) < density) out.amp[h] = 1.0f / std::pow(static_cast<float>(h), 0.3f);
}

// metallic: dense clangorous partials with random amplitudes and phases; the density grows with position.
void metallic(float t, Harmonics& out) {
  const float density = 0.5f + 0.4f * t;
  for (int h = 2; h <= 160; ++h) {
    if (random01(51, static_cast<uint32_t>(h)) >= density) continue;
    out.amp[h] = (0.3f + random01(52, static_cast<uint32_t>(h))) / std::pow(static_cast<float>(h), 0.4f);
    out.phase[h] = kTwoPi * random01(53, static_cast<uint32_t>(h));
  }
}

// resonant-sweep: a 1/h spectrum with a strong peak moving up through the harmonics.
void resonantSweep(float t, Harmonics& out) {
  const float centre = std::exp(t * std::log(120.0f));
  for (int h = 1; h <= kMaxHarmonics; ++h)
    out.amp[h] = (0.15f + 4.0f * gauss(static_cast<float>(h) - centre, 0.6f + 0.1f * centre)) / static_cast<float>(h);
}

// comb: a saw whose spectrum is notched every `period` harmonics, the spacing sweeping from wide to narrow.
void comb(float t, Harmonics& out) {
  const float period = 40.0f * std::pow(0.05f, t);
  for (int h = 1; h <= kMaxHarmonics; ++h)
    out.amp[h] = (0.08f + 0.92f * std::fabs(std::sin(kPi * static_cast<float>(h) / period))) / static_cast<float>(h);
}

// airy: a weak fundamental under scattered upper partials (breath, air); position brightens it.
void airy(float t, Harmonics& out) {
  const float reach = 25.0f + 150.0f * t;
  out.amp[1] = 0.08f;
  for (int h = 4; h <= kMaxHarmonics; ++h) {
    out.amp[h] = (0.4f + random01(61, static_cast<uint32_t>(h))) * std::exp(-static_cast<float>(h) / reach) / std::sqrt(static_cast<float>(h));
    out.phase[h] = kTwoPi * random01(62, static_cast<uint32_t>(h));
  }
}

// growl: low-pitched bass formants, closed (u) -> open (a), with a sawtooth source.
void growl(float t, Harmonics& out) { formantSpectrum(out, (1.0f - t) * 4.0f, 55.0f, 0.8f); }

// noise-band: a band of partials with random phases (pitched noise), narrow -> wide.
void noiseBand(float t, Harmonics& out) {
  const float centre = 24.0f;
  const float half = 1.5f + 36.0f * t;
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    const float d = std::fabs(static_cast<float>(h) - centre);
    out.amp[h] = clamp01(half - d + 1.0f) * (0.5f + random01(71, static_cast<uint32_t>(h)));
    out.phase[h] = kTwoPi * random01(72, static_cast<uint32_t>(h));
  }
}

// chaos: seeded random harmonic sets (the keyframes) that morph into one another from frame to frame.
void chaos(float t, Harmonics& out) {
  constexpr int kKeys = 8;
  const float pos = t * static_cast<float>(kKeys - 1);
  const int k = pos >= static_cast<float>(kKeys - 1) ? kKeys - 2 : static_cast<int>(pos);
  const float w = pos - static_cast<float>(k);
  for (int h = 1; h <= kMaxHarmonics; ++h) {
    float a[2];
    for (int j = 0; j < 2; ++j) {
      const uint32_t i = static_cast<uint32_t>(h) + 997U * static_cast<uint32_t>(k + j);
      a[j] = random01(81, i) < 0.3f ? random01(82, i) : 0.0f;
    }
    out.amp[h] = lerp(a[0], a[1], w) / std::pow(static_cast<float>(h), 0.7f);
    out.phase[h] = kTwoPi * random01(83, static_cast<uint32_t>(h));
  }
}

// spectral-swell: partials fade in from the top down; the fundamental is the last to arrive.
void spectralSwell(float t, Harmonics& out) {
  constexpr int kTop = 64;
  const float front = t * static_cast<float>(kTop + 8) + 1.0f;  // how far the fade has travelled down from the top
  for (int h = 1; h <= kTop; ++h)
    out.amp[h] = clamp01((front - static_cast<float>(kTop - h)) / 8.0f) / std::pow(static_cast<float>(h), 0.8f);
}

// ----- waveform recipes ----------------------------------------------------------------------------------------

float phaseAt(int n) { return static_cast<float>(n) / static_cast<float>(kTableSize); }

// saw-sync: a saw read by a slave oscillator at 1x -> 8x, the classic hard-sync sweep.
void sawSync(float t, float* wave) {
  const float ratio = 1.0f + 7.0f * t;
  for (int n = 0; n < kTableSize; ++n) wave[n] = 2.0f * frac(phaseAt(n) * ratio) - 1.0f;
}

// sine-fold: a sine pushed through a wavefolder with a growing drive.
void sineFold(float t, float* wave) {
  const float drive = 0.3f + 11.0f * t;
  for (int n = 0; n < kTableSize; ++n) wave[n] = std::sin(drive * std::sin(kTwoPi * phaseAt(n)));
}

// 2-op phase modulation with a modulator at `ratio` times the carrier, index 0 -> 7.
void fm(float t, float ratio, float* wave) {
  const float index = 7.0f * t;
  for (int n = 0; n < kTableSize; ++n) {
    const float x = kTwoPi * phaseAt(n);
    wave[n] = std::sin(x + index * std::sin(ratio * x));
  }
}
void fm11(float t, float* wave) { fm(t, 1.0f, wave); }
void fm12(float t, float* wave) { fm(t, 2.0f, wave); }
void fm13(float t, float* wave) { fm(t, 3.0f, wave); }

// fm-feedback: single-operator feedback FM; the loop is run for a few cycles to settle, then one is kept.
void fmFeedback(float t, float* wave) {
  const float beta = 3.4f * t;
  float y = 0.0f;
  for (int pass = 0; pass < 4; ++pass)
    for (int n = 0; n < kTableSize; ++n) {
      y = std::sin(kTwoPi * phaseAt(n) + beta * y);
      wave[n] = y;
    }
}

// phase-distortion: a resonant phase-distortion sweep, a falling window over a sine of 1x -> 15x.
void phaseDistortion(float t, float* wave) {
  const float resonance = 1.0f + 14.0f * t;
  for (int n = 0; n < kTableSize; ++n) wave[n] = (1.0f - phaseAt(n)) * std::cos(kTwoPi * resonance * phaseAt(n));
}

// sub: a strong fundamental plus the octave, clean -> slightly driven.
void sub(float t, float* wave) {
  const float drive = 0.7f + 4.0f * t;
  for (int n = 0; n < kTableSize; ++n) {
    const float x = kTwoPi * phaseAt(n);
    wave[n] = std::tanh(drive * (std::sin(x) + 0.5f * std::sin(2.0f * x)));
  }
}

// digital: a saw that is sample-held and quantized, mild -> harsh.
void digital(float t, float* wave) {
  const int hold = 1 + static_cast<int>(t * 31.0f);
  const float levels = 3.0f + 61.0f * (1.0f - t) * (1.0f - t);
  for (int n = 0; n < kTableSize; ++n) {
    const float held = 2.0f * phaseAt(n - n % hold) - 1.0f;
    wave[n] = std::round(held * levels) / levels;
  }
}

// ---------------------------------------------------------------------------------------------------------------
struct Recipe {
  SpectralRecipe spectral;
  WaveRecipe wave;
};

// In the order of the Wavetable enum of the Patch schema.
constexpr Recipe kRecipes[kTableCount] = {
    {basicShapes, nullptr},    {pulseWidth, nullptr},   {nullptr, sawSync},       {nullptr, sineFold},
    {harmonicsBrightness, nullptr}, {hollow, nullptr},  {drawbar, nullptr},       {vowels, nullptr},
    {choir, nullptr},          {softPad, nullptr},      {strings, nullptr},       {brass, nullptr},
    {reed, nullptr},           {pluck, nullptr},        {glass, nullptr},         {bell, nullptr},
    {chime, nullptr},          {metallic, nullptr},     {nullptr, fm11},          {nullptr, fm12},
    {nullptr, fm13},           {nullptr, fmFeedback},   {nullptr, phaseDistortion}, {resonantSweep, nullptr},
    {comb, nullptr},           {airy, nullptr},         {nullptr, sub},           {growl, nullptr},
    {nullptr, digital},        {noiseBand, nullptr},    {chaos, nullptr},         {spectralSwell, nullptr},
};

// ---------------------------------------------------------------------------------------------------------------
// FFT of 2048 points (radix 2); smaller power-of-two sizes use the same twiddles with a stride.
float g_cos[kTableSize / 2];
float g_sin[kTableSize / 2];
float g_re[kTableSize];
float g_im[kTableSize];
float g_wave[kTableSize];

struct Spectrum {
  float re[kMaxHarmonics + 1];  // harmonic h as the complex coefficient c with frame(x) = sum_h Re(c_h e^(2 pi i h x))
  float im[kMaxHarmonics + 1];
};
Spectrum g_spectrum[2];
Harmonics g_harmonics;

void fft(float* re, float* im, int n, bool inverse) {
  for (int i = 1, j = 0; i < n; ++i) {
    int bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const float tr = re[i], ti = im[i];
      re[i] = re[j];
      im[i] = im[j];
      re[j] = tr;
      im[j] = ti;
    }
  }
  const float sign = inverse ? 1.0f : -1.0f;
  for (int len = 2; len <= n; len <<= 1) {
    const int half = len >> 1;
    const int stride = kTableSize / len;
    for (int i = 0; i < n; i += len)
      for (int k = 0; k < half; ++k) {
        const float wr = g_cos[k * stride];
        const float wi = sign * g_sin[k * stride];
        const int a = i + k, b = a + half;
        const float xr = re[b] * wr - im[b] * wi;
        const float xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
  }
}

void makeSpectrum(const Recipe& recipe, float t, Spectrum& out) {
  if (recipe.spectral) {
    for (int h = 0; h <= kMaxHarmonics; ++h) g_harmonics.amp[h] = g_harmonics.phase[h] = 0.0f;
    recipe.spectral(t, g_harmonics);
    // A sin(theta + phi) = Re(c e^(i theta)) with c = A (sin phi - i cos phi).
    for (int h = 1; h <= kMaxHarmonics; ++h) {
      out.re[h] = g_harmonics.amp[h] * std::sin(g_harmonics.phase[h]);
      out.im[h] = -g_harmonics.amp[h] * std::cos(g_harmonics.phase[h]);
    }
  } else {
    recipe.wave(t, g_wave);
    for (int n = 0; n < kTableSize; ++n) {
      g_re[n] = g_wave[n];
      g_im[n] = 0.0f;
    }
    fft(g_re, g_im, kTableSize, false);
    const float scale = 2.0f / static_cast<float>(kTableSize);
    for (int h = 1; h <= kMaxHarmonics; ++h) {
      out.re[h] = g_re[h] * scale;
      out.im[h] = g_im[h] * scale;
    }
  }
}

// Synthesizes the same mip level of two frames with one complex inverse FFT: the first frame comes out in the real
// part, the second in the imaginary part (both spectra are Hermitian).
void synthesizePair(int mip, const Spectrum& a, const Spectrum& b, float* outA, float* outB) {
  const int length = mipLength(mip);
  const int limit = kMaxHarmonics >> mip;
  for (int i = 0; i < length; ++i) g_re[i] = g_im[i] = 0.0f;
  for (int h = 1; h <= limit; ++h) {
    g_re[h] = 0.5f * (a.re[h] - b.im[h]);
    g_im[h] = 0.5f * (a.im[h] + b.re[h]);
    g_re[length - h] = 0.5f * (a.re[h] + b.im[h]);
    g_im[length - h] = 0.5f * (b.re[h] - a.im[h]);
  }
  fft(g_re, g_im, length, true);
  for (int i = 0; i < length; ++i) {
    outA[i] = g_re[i];
    outB[i] = g_im[i];
  }
}

}  // namespace

void generateWavetables() {
  if (g_generated) return;
  for (int i = 0; i < kTableSize / 2; ++i) {
    const double a = 6.283185307179586 * i / kTableSize;
    g_cos[i] = static_cast<float>(std::cos(a));
    g_sin[i] = static_cast<float>(std::sin(a));
  }
  for (int table = 0; table < kTableCount; ++table) {
    for (int frame = 0; frame < kTableFrames; frame += 2) {
      float* out[2] = {g_tables[table][frame], g_tables[table][frame + 1]};
      for (int j = 0; j < 2; ++j)
        makeSpectrum(kRecipes[table], static_cast<float>(frame + j) / static_cast<float>(kTableFrames - 1), g_spectrum[j]);
      float scale[2] = {1.0f, 1.0f};
      for (int mip = 0; mip < kMipLevels; ++mip) {
        float* a = out[0] + mipOffset(mip);
        float* b = out[1] + mipOffset(mip);
        synthesizePair(mip, g_spectrum[0], g_spectrum[1], a, b);
        if (mip == 0) {
          // Every frame peaks at 1; all mips of a frame share the scale, so a mip change does not jump in level.
          float* first[2] = {a, b};
          for (int j = 0; j < 2; ++j) {
            float peak = 0.0f;
            for (int i = 0; i < kTableSize; ++i) peak = std::fabs(first[j][i]) > peak ? std::fabs(first[j][i]) : peak;
            scale[j] = peak > 1e-9f ? 1.0f / peak : 1.0f;
          }
        }
        const int length = mipLength(mip);
        for (int i = 0; i < length; ++i) {
          a[i] *= scale[0];
          b[i] *= scale[1];
        }
      }
    }
  }
  g_generated = true;
}

const float* tableFrame(int table, int mip, int frame) {
  table = table < 0 ? 0 : (table >= kTableCount ? kTableCount - 1 : table);
  mip = mip < 0 ? 0 : (mip >= kMipLevels ? kMipLevels - 1 : mip);
  frame = frame < 0 ? 0 : (frame >= kTableFrames ? kTableFrames - 1 : frame);
  return g_tables[table][frame] + mipOffset(mip);
}

int mipForFrequency(float frequency, float sampleRate) {
  const float nyquist = 0.5f * sampleRate;
  for (int mip = 0; mip < kMipLevels - 1; ++mip)
    if (static_cast<float>(kMaxHarmonics >> mip) * frequency <= nyquist) return mip;
  return kMipLevels - 1;
}

}  // namespace llmsynth
