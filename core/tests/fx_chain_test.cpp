// The effects chain as the engine wires it, through the C ABI only: every fx.* parameter is audible, the Patch tempo
// drives the synced delay, and nothing the engine renders exceeds full scale.
#include <cmath>
#include <cstring>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kBlock = 128;

static void setP(ParamId id, float v) { llm_set_param(static_cast<int>(id), v); }

struct Stereo {
  std::vector<float> l, r;
};

static Stereo capture(float seconds) {
  static float l[kBlock], r[kBlock];
  Stereo out;
  const int blocks = static_cast<int>(seconds * kSr) / kBlock;
  for (int b = 0; b < blocks; ++b) {
    llm_process(l, r, kBlock);
    out.l.insert(out.l.end(), l, l + kBlock);
    out.r.insert(out.r.end(), r, r + kBlock);
  }
  return out;
}

// A short plucked burst, so that echoes and tails stand out from the note itself.
static void pluck() {
  setP(ParamId::ampEnv_attack, 0.5f);
  setP(ParamId::ampEnv_decay, 20.0f);
  setP(ParamId::ampEnv_sustain, 0.0f);
  setP(ParamId::ampEnv_release, 5.0f);
  setP(ParamId::voice_drift, 0.0f);
  setP(ParamId::filter_cutoff, 20000.0f);
}

static double energy(const std::vector<float>& x, double fromSec, double toSec) {
  double e = 0.0;
  const size_t a = static_cast<size_t>(fromSec * kSr), b = static_cast<size_t>(toSec * kSr);
  for (size_t i = a; i < b && i < x.size(); ++i) e += static_cast<double>(x[i]) * x[i];
  return e;
}

static void loadBlob(const PatchBlob& blob) {
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch(0) == 0);
}

// ---- Every fx.* parameter is audible -----------------------------------------------------------------------------

static void setBaseline() {
  llm_init(kSr);
  pluck();
  setP(ParamId::fx_drive_amount, 40.0f);
  setP(ParamId::fx_drive_mix, 60.0f);
  setP(ParamId::fx_chorus_mix, 50.0f);
  setP(ParamId::fx_delay_mix, 50.0f);
  setP(ParamId::fx_delay_sync, 1.0f);
  setP(ParamId::fx_delay_division, 5.0f);  // 1/8 at 120 BPM: 250 ms
  setP(ParamId::fx_reverb_mix, 50.0f);
  setP(ParamId::fx_tone_tilt, 0.0f);
}

static Stereo renderBaseline(ParamId id, float value, bool change) {
  setBaseline();
  if (change) setP(id, value);
  llm_note_on(57, 110);
  return capture(2.0f);
}

static void testEveryFxParameterChangesTheSound() {
  struct Case { ParamId id; float value; };
  const Case cases[] = {
      {ParamId::fx_drive_amount, 90.0f},   {ParamId::fx_drive_mix, 10.0f},   {ParamId::fx_chorus_rate, 3.0f},
      {ParamId::fx_chorus_depth, 100.0f},  {ParamId::fx_chorus_mix, 100.0f}, {ParamId::fx_delay_time, 700.0f},
      {ParamId::fx_delay_sync, 0.0f},      {ParamId::fx_delay_division, 8.0f}, {ParamId::fx_delay_feedback, 85.0f},
      {ParamId::fx_delay_damping, 100.0f}, {ParamId::fx_delay_pingPong, 0.0f}, {ParamId::fx_delay_mix, 100.0f},
      {ParamId::fx_reverb_size, 100.0f},   {ParamId::fx_reverb_decay, 8.0f}, {ParamId::fx_reverb_damping, 100.0f},
      {ParamId::fx_reverb_preDelay, 120.0f}, {ParamId::fx_reverb_mix, 100.0f}, {ParamId::fx_tone_tilt, 6.0f},
  };
  CHECK(sizeof(cases) / sizeof(cases[0]) == 18);
  const Stereo base = renderBaseline(ParamId::fx_tone_tilt, 0.0f, false);
  CHECK(energy(base.l, 0.0, 2.0) > 0.0);
  for (const Case& c : cases) {
    // fx.delay.time only matters when the delay is not synced: switch sync off for that one.
    Stereo changed;
    if (c.id == ParamId::fx_delay_time) {
      setBaseline();
      setP(ParamId::fx_delay_sync, 0.0f);
      llm_note_on(57, 110);
      const Stereo ref = capture(2.0f);
      setBaseline();
      setP(ParamId::fx_delay_sync, 0.0f);
      setP(ParamId::fx_delay_time, c.value);
      llm_note_on(57, 110);
      changed = capture(2.0f);
      double diff = 0.0;
      for (size_t i = 0; i < ref.l.size(); ++i) diff += std::fabs(ref.l[i] - changed.l[i]);
      CHECK(diff > 1.0);
      continue;
    }
    changed = renderBaseline(c.id, c.value, true);
    double diff = 0.0;
    for (size_t i = 0; i < base.l.size(); ++i) diff += std::fabs(base.l[i] - changed.l[i]) + std::fabs(base.r[i] - changed.r[i]);
    if (!(diff > 1.0)) std::fprintf(stderr, "fx parameter id %d did not change the sound (diff %g)\n", static_cast<int>(c.id), diff);
    CHECK(diff > 1.0);
  }
}

// ---- The delay follows the Patch tempo ------------------------------------------------------------------------------

static Stereo renderSyncedEcho(float tempo, int division, float seconds) {
  llm_init(kSr);
  PatchBlob blob;
  setDefaults(blob);
  blob.tempo = tempo;
  blob.engine.fx_delay_sync = 1;
  blob.engine.fx_delay_division = division;
  blob.engine.fx_delay_feedback = 0.0f;
  blob.engine.fx_delay_damping = 0.0f;
  blob.engine.fx_delay_pingPong = 0;
  blob.engine.fx_delay_mix = 100.0f;
  loadBlob(blob);
  pluck();
  llm_note_on(60, 110);
  return capture(seconds);
}

static void testSyncedDelayFollowsTheTempoAndTheDivision() {
  // 1/4 at 60 BPM is 1000 ms; at 120 BPM 500 ms. The burst lasts ~30 ms: the echo is there, and nothing in between.
  Stereo a = renderSyncedEcho(60.0f, 8, 1.6f);
  CHECK(energy(a.l, 1.0, 1.06) > 1e-3);
  CHECK(energy(a.l, 0.2, 0.95) < 1e-6);
  Stereo b = renderSyncedEcho(120.0f, 8, 1.2f);
  CHECK(energy(b.l, 0.5, 0.56) > 1e-3);
  CHECK(energy(b.l, 0.2, 0.45) < 1e-6);
  CHECK(energy(b.l, 0.9, 1.2) < 1e-6);  // no feedback: a single echo
  Stereo c = renderSyncedEcho(120.0f, 2, 1.0f);  // 1/16: 125 ms
  CHECK(energy(c.l, 0.125, 0.18) > 1e-3);
}

static void testSyncedDelayIsCappedAtTwoSeconds() {
  Stereo a = renderSyncedEcho(40.0f, 10, 2.6f);  // 1/2 at 40 BPM would be 3000 ms
  CHECK(energy(a.l, 2.0, 2.06) > 1e-3);
  CHECK(energy(a.l, 0.2, 1.95) < 1e-6);
}

static void testUnsyncedDelayIgnoresTheTempo() {
  llm_init(kSr);
  PatchBlob blob;
  setDefaults(blob);
  blob.tempo = 60.0f;
  blob.engine.fx_delay_sync = 0;
  blob.engine.fx_delay_time = 300.0f;
  blob.engine.fx_delay_feedback = 0.0f;
  blob.engine.fx_delay_damping = 0.0f;
  blob.engine.fx_delay_pingPong = 0;
  blob.engine.fx_delay_mix = 100.0f;
  loadBlob(blob);
  pluck();
  llm_note_on(60, 110);
  const Stereo a = capture(0.6f);
  CHECK(energy(a.l, 0.3, 0.36) > 1e-3);
  CHECK(energy(a.l, 0.1, 0.28) < 1e-6);
}

// ---- The output limiter -----------------------------------------------------------------------------------------------

static void testNoOutputSampleExceedsFullScale() {
  llm_init(kSr);
  PatchBlob blob;
  setDefaults(blob);
  blob.engine.voice_level = 6.0f;
  blob.engine.oscA_level = 100.0f;
  blob.engine.oscB_level = 100.0f;
  blob.engine.noise_level = 100.0f;
  blob.engine.fx_drive_amount = 100.0f;
  blob.engine.fx_tone_tilt = 6.0f;
  blob.engine.fx_delay_mix = 40.0f;
  blob.engine.fx_delay_feedback = 90.0f;
  blob.engine.fx_reverb_mix = 40.0f;
  blob.engine.fx_chorus_mix = 40.0f;
  loadBlob(blob);
  for (int n = 0; n < 16; ++n) llm_note_on(36 + 3 * n, 127);
  const Stereo out = capture(3.0f);
  double peak = 0.0;
  for (size_t i = 0; i < out.l.size(); ++i) peak = std::fmax(peak, std::fmax(std::fabs(out.l[i]), std::fabs(out.r[i])));
  CHECK(peak <= 1.0);
  CHECK(peak > 0.3);
  // The same without the effects is not what limits it: the limiter is always on and has no parameter.
  PatchBlob dry = blob;
  dry.engine.fx_drive_amount = 0.0f;
  dry.engine.fx_delay_mix = 0.0f;
  dry.engine.fx_reverb_mix = 0.0f;
  dry.engine.fx_chorus_mix = 0.0f;
  dry.engine.fx_tone_tilt = 0.0f;
  llm_init(kSr);
  loadBlob(dry);
  for (int n = 0; n < 16; ++n) llm_note_on(36 + 3 * n, 127);
  const Stereo out2 = capture(1.0f);
  double peak2 = 0.0;
  for (size_t i = 0; i < out2.l.size(); ++i) peak2 = std::fmax(peak2, std::fmax(std::fabs(out2.l[i]), std::fabs(out2.r[i])));
  CHECK(peak2 <= 1.0);
}

int main() {
  testEveryFxParameterChangesTheSound();
  testSyncedDelayFollowsTheTempoAndTheDivision();
  testSyncedDelayIsCappedAtTwoSeconds();
  testUnsyncedDelayIgnoresTheTempo();
  testNoOutputSampleExceedsFullScale();
  return finish();
}
