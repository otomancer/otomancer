// The offline render through the core's C ABI: standard signal, tail, determinism, the render checks and WAV output.
#include <cmath>
#include <cstring>
#include <string>

#include "check.h"
#include "patch_schema.h"
#include "render.h"
#include "wav.h"

using namespace llmsynth::render;
namespace schema = llmsynth::schema;

namespace {
constexpr double kInitLufs = -17.94;  // Init on the standard signal at 48 kHz (-18.01 before ticket 05: cubic table interpolation is 0.07 dB brighter)

schema::PatchBlob initPatch() {
  schema::PatchBlob p;
  schema::setDefaults(p);
  return p;
}

bool renderBlob(const schema::PatchBlob& p, const Script& script, double sr, Audio* audio, uint32_t seed = 0) {
  std::string err;
  const bool ok = renderPatch(&p, sizeof(p), script, sr, seed, audio, &err);
  if (!ok) std::fprintf(stderr, "render failed: %s\n", err.c_str());
  return ok;
}
}  // namespace

static void testInitPatchStandardSignalIsAudibleAndCleanAndEndsInItsTail() {
  const schema::PatchBlob p = initPatch();
  Audio a;
  CHECK(renderBlob(p, standardSignal(false, p.tempo, 48000.0), 48000.0, &a));
  const Report r = analyze(a);
  CHECK(r.nonFinite == 0);
  CHECK(r.nonSilent);
  CHECK(r.truePeakDbtp <= 0.0);
  // Held 2 s, default release 300 ms (60 dB): the tail stops at -90 dBFS well before the 6 s limit.
  CHECK(a.left.size() > 2 * 48000 && a.left.size() < 4 * 48000);
  CHECK(a.left.size() == a.right.size());
  // Init's loudness is frozen: its voice.level default (-14 dB) was chosen to meet the -18 LUFS +- 1 of the factory
  // loudness reference, so a change to the engine or the default that moves it must be deliberate.
  CHECK_ABS(r.lufs, -18.0, 1.0);
  CHECK_ABS(r.lufs, kInitLufs, 0.05);
}

static void testNoiseLevelDoesNotDependOnTheSampleRate() {
  // Noise alone: white noise has a per-sample level, so without a sample-rate term its power spectral density
  // (and the loudness) would fall 3 dB per doubling of the rate. 48 kHz is the reference.
  schema::PatchBlob p = initPatch();
  p.engine.oscA_level = 0.0f;
  p.engine.oscB_level = 0.0f;
  p.engine.noise_level = 100.0f;
  p.engine.noise_color = 0.0f;
  double ref = 0.0;
  for (double sr : {48000.0, 44100.0, 96000.0, 192000.0}) {
    Audio a;
    CHECK(renderBlob(p, standardSignal(false, p.tempo, sr), sr, &a));
    const Report r = analyze(a);
    CHECK(r.nonSilent);
    if (sr == 48000.0) ref = r.lufs;
    else CHECK_ABS(r.lufs, ref, 0.3);
  }
}

static void testRenderIsDeterministicForTheSameSeed() {
  const schema::PatchBlob p = initPatch();
  Audio a, b;
  const Script s = standardSignal(false, p.tempo, 44100.0);
  CHECK(renderBlob(p, s, 44100.0, &a, 7));
  CHECK(renderBlob(p, s, 44100.0, &b, 7));
  CHECK(a.left == b.left && a.right == b.right);
}

static void testTailIsCappedAtSixSeconds() {
  schema::PatchBlob p = initPatch();
  p.engine.ampEnv_release = 2000.0f;  // would take 2 s per 60 dB; with a sustaining note released at 1 s
  Script s;
  s.events.push_back({0, Event::On, 60, 100});
  s.untilFrame = 0;
  // No release: the note sounds forever, so the tail never reaches silence and the cap applies.
  Audio a;
  CHECK(renderBlob(p, s, 48000.0, &a));
  CHECK(a.left.size() == 6 * 48000);
}

static void testSilentPatchIsReportedSilent() {
  schema::PatchBlob p = initPatch();
  p.engine.oscA_level = 0.0f;
  Audio a;
  CHECK(renderBlob(p, standardSignal(false, p.tempo, 48000.0), 48000.0, &a));
  const Report r = analyze(a);
  CHECK(!r.nonSilent);
  CHECK(!checkReport(r, Expectation{}).empty());
}

static void testRejectsABlobOfTheWrongSize() {
  Audio a;
  std::string err;
  const char tiny[8] = {};
  CHECK(!renderPatch(tiny, sizeof(tiny), Script{}, 48000.0, 0, &a, &err));
  CHECK(!err.empty());
}

static void testChecksNameEveryFailure() {
  Report ok;
  ok.lufs = -18.0;
  ok.truePeakDbtp = -3.0;
  ok.nonSilent = true;
  ok.nonFinite = 0;
  Expectation any;
  CHECK(checkReport(ok, any).empty());

  Report nan = ok;
  nan.nonFinite = 3;
  CHECK(checkReport(nan, any).size() == 1);

  Report clipped = ok;
  clipped.truePeakDbtp = 0.4;
  CHECK(checkReport(clipped, any).size() == 1);

  Expectation window;
  window.checkLoudness = true;
  window.targetLufs = -18.0;
  window.toleranceLu = 1.0;
  CHECK(checkReport(ok, window).empty());
  Report edge = ok;
  edge.lufs = -17.0;
  CHECK(checkReport(edge, window).empty());  // the window is inclusive
  edge.lufs = -16.9;
  CHECK(checkReport(edge, window).size() == 1);
  edge.lufs = -19.2;
  CHECK(checkReport(edge, window).size() == 1);
}

static void testWavFloat32Stereo() {
  Audio a;
  a.sampleRate = 44100.0;
  a.left = {0.5f, -0.25f, 1.0f};
  a.right = {0.0f, 0.125f, -1.0f};
  const std::string w = encodeWavFloat32(a);
  CHECK(w.size() == 44 + 3 * 2 * 4);
  CHECK(w.compare(0, 4, "RIFF") == 0 && w.compare(8, 4, "WAVE") == 0 && w.compare(12, 4, "fmt ") == 0 && w.compare(36, 4, "data") == 0);
  auto u16 = [&](size_t o) { return static_cast<unsigned>(static_cast<unsigned char>(w[o]) | (static_cast<unsigned char>(w[o + 1]) << 8)); };
  auto u32 = [&](size_t o) { return u16(o) | (u16(o + 2) << 16); };
  CHECK(u16(20) == 3 && u16(22) == 2 && u32(24) == 44100 && u16(34) == 32 && u32(40) == 24 && u32(4) == 36 + 24);
  float s[6];
  std::memcpy(s, w.data() + 44, sizeof(s));
  CHECK(s[0] == 0.5f && s[1] == 0.0f && s[2] == -0.25f && s[3] == 0.125f && s[4] == 1.0f && s[5] == -1.0f);
}

int main() {
  testInitPatchStandardSignalIsAudibleAndCleanAndEndsInItsTail();
  testNoiseLevelDoesNotDependOnTheSampleRate();
  testRenderIsDeterministicForTheSameSeed();
  testTailIsCappedAtSixSeconds();
  testSilentPatchIsReportedSilent();
  testRejectsABlobOfTheWrongSize();
  testChecksNameEveryFailure();
  testWavFloat32Stereo();
  return finish();
}
