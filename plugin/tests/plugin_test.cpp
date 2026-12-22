// The Plugin through its CLAP entry points: identity, notes and MIDI from the host, any block size and sample rate, no
// allocation while it processes, the Plugin host's clock, independent instances, and the six host parameters.
#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <filesystem>
#if defined(_WIN32)
#include <process.h>
#define getpid _getpid
#else
#include <unistd.h>
#endif
#include <cstring>
#include <new>
#include <string>
#include <vector>

#include "check.h"
#include "factory_presets.h"
#include "otomancer.h"
#include "patch_schema.h"
#include "test_host.h"

namespace schema = llmsynth::schema;
using testhost::Audio;
using testhost::Event;
using testhost::Host;

#include "alloc_counter.h"

namespace {

Event on(uint64_t frame, int note, int velocity = 100) { return {frame, Event::NoteOn, note, velocity, 0}; }
Event off(uint64_t frame, int note) { return {frame, Event::NoteOff, note, 0, 0}; }
Event midi(uint64_t frame, int status, int d1, int d2) { return {frame, Event::Midi, status, d1, d2}; }
Event param(uint64_t frame, int id, double value) { Event e{frame, Event::Param, id, 0, 0}; e.value = value; return e; }
Event cc(uint64_t frame, int number, int value) { return midi(frame, 0xB0, number, value); }
Event bend(uint64_t frame, int value14) { return midi(frame, 0xE0, value14 & 0x7F, value14 >> 7); }

double rms(const std::vector<float>& v, size_t from, size_t to) {
  double sum = 0.0;
  for (size_t i = from; i < to; ++i) sum += static_cast<double>(v[i]) * v[i];
  return std::sqrt(sum / static_cast<double>(to - from));
}
double peak(const std::vector<float>& v, size_t from, size_t to) {
  double p = 0.0;
  for (size_t i = from; i < to; ++i) p = std::fmax(p, std::fabs(v[i]));
  return p;
}
bool finite(const Audio& a) {
  for (size_t i = 0; i < a.left.size(); ++i)
    if (!std::isfinite(a.left[i]) || !std::isfinite(a.right[i])) return false;
  return true;
}
double maxDiff(const Audio& a, const Audio& b) {
  if (a.left.size() != b.left.size()) return 1e9;
  double d = 0.0;
  for (size_t i = 0; i < a.left.size(); ++i) d = std::fmax(d, std::fmax(std::fabs(a.left[i] - b.left[i]), std::fabs(a.right[i] - b.right[i])));
  return d;
}
// As maxDiff, from a frame on: a live instance moves to its output volume over 10 ms, a restored one starts there.
double maxDiffFrom(const Audio& a, const Audio& b, size_t from) {
  if (a.left.size() != b.left.size()) return 1e9;
  double d = 0.0;
  for (size_t i = from; i < a.left.size(); ++i) d = std::fmax(d, std::fmax(std::fabs(a.left[i] - b.left[i]), std::fabs(a.right[i] - b.right[i])));
  return d;
}
int zeroCrossings(const std::vector<float>& v, size_t from, size_t to) {
  int n = 0;
  for (size_t i = from + 1; i < to; ++i) n += (v[i - 1] < 0.0f) != (v[i] < 0.0f);
  return n;
}

schema::PatchBlob defaultPatch() {
  schema::PatchBlob p;
  schema::setDefaults(p);
  return p;
}

}  // namespace

// ---- identity (ADR 0006: permanent) -----------------------------------------------------------------------------------
static void testIdentityIsTheOneOfADR0006() {
  otomancer_entry_init("");
  const auto* factory = static_cast<const clap_plugin_factory*>(otomancer_entry_get_factory(CLAP_PLUGIN_FACTORY_ID));
  CHECK(factory != nullptr);
  CHECK(otomancer_entry_get_factory("no.such.factory") == nullptr);
  CHECK(factory->get_plugin_count(factory) == 1);
  const clap_plugin_descriptor* d = factory->get_plugin_descriptor(factory, 0);
  CHECK(std::strcmp(d->id, "app.otomancer.otomancer") == 0);
  CHECK(std::strcmp(d->vendor, "Otomancer") == 0);
  CHECK(std::strcmp(d->name, "Otomancer") == 0);
  bool instrument = false, audioEffect = false;
  for (const char* const* f = d->features; *f; ++f) {
    instrument |= std::strcmp(*f, CLAP_PLUGIN_FEATURE_INSTRUMENT) == 0;
    audioEffect |= std::strcmp(*f, CLAP_PLUGIN_FEATURE_AUDIO_EFFECT) == 0;
  }
  CHECK(instrument && !audioEffect);
  otomancer_entry_deinit();
}

static void testThePluginTakesNotesAndReturnsStereoAudioOnly() {
  Host h;
  CHECK(h.ok());
  const auto* audio = static_cast<const clap_plugin_audio_ports*>(h.plugin()->get_extension(h.plugin(), CLAP_EXT_AUDIO_PORTS));
  const auto* notes = static_cast<const clap_plugin_note_ports*>(h.plugin()->get_extension(h.plugin(), CLAP_EXT_NOTE_PORTS));
  CHECK(audio && notes);
  CHECK(audio->count(h.plugin(), true) == 0 && audio->count(h.plugin(), false) == 1);
  clap_audio_port_info info;
  CHECK(audio->get(h.plugin(), 0, false, &info) && info.channel_count == 2);
  CHECK(notes->count(h.plugin(), true) == 1 && notes->count(h.plugin(), false) == 0);
  clap_note_port_info ni;
  CHECK(notes->get(h.plugin(), 0, true, &ni));
  CHECK((ni.supported_dialects & CLAP_NOTE_DIALECT_CLAP) && (ni.supported_dialects & CLAP_NOTE_DIALECT_MIDI));
}

// ---- notes ------------------------------------------------------------------------------------------------------------
static void testANoteFromTheHostSoundsFromItsFrameAndFallsSilentAfterItsRelease() {
  Host h;
  const Audio a = h.render({on(1000, 60), off(24000, 60)}, 96000, 256);
  CHECK(finite(a));
  CHECK(peak(a.left, 0, 1000) == 0.0 && peak(a.right, 0, 1000) == 0.0);  // nothing before the note: sample accurate
  CHECK(rms(a.left, 1000, 5000) > 0.01 && rms(a.right, 1000, 5000) > 0.01);
  CHECK(rms(a.left, 90000, 96000) < 1e-4);  // released, tail over
}

static void testMidiNotesWorkLikeClapNotes() {
  Host h1, h2;
  const Audio viaClap = h1.render({on(500, 64, 90), off(20000, 64)}, 48000, 128);
  const Audio viaMidi = h2.render({midi(500, 0x90, 64, 90), midi(20000, 0x80, 64, 0)}, 48000, 128);
  CHECK(maxDiff(viaClap, viaMidi) == 0.0);
  Host h3;
  const Audio zeroVelocityOff = h3.render({midi(500, 0x90, 64, 90), midi(20000, 0x90, 64, 0)}, 48000, 128);
  CHECK(maxDiff(viaClap, zeroVelocityOff) == 0.0);
}

static void testPitchBendUsesTheFull14BitRangeAndTheCentreIsNoBend() {
  const size_t n = 24064;  // a multiple of 128 and of 256
  // The oracle is the core itself: a MIDI bend of 16383 is its +1, 0 is its -1, 8192 is no bend.
  auto core = [&](float bendValue) {
    Audio a;
    a.left.assign(n, 0.0f);
    a.right.assign(n, 0.0f);
    llm_init(48000.0f);
    llm_note_on(57, 100);
    llm_pitch_bend(bendValue);
    for (size_t at = 0; at < n; at += 128) llm_process(a.left.data() + at, a.right.data() + at, 128);
    return a;
  };
  Host centre, up, down;
  const Audio c = centre.render({on(0, 57), bend(0, 8192)}, n, 256);
  const Audio u = up.render({on(0, 57), bend(0, 16383)}, n, 256);
  const Audio d = down.render({on(0, 57), bend(0, 0)}, n, 256);
  CHECK(maxDiff(c, core(0.0f)) == 0.0);
  CHECK(maxDiff(u, core(1.0f)) == 0.0);
  CHECK(maxDiff(d, core(-1.0f)) == 0.0);
  // and the bend is heard: the default range is 2 semitones each way
  const double zc = zeroCrossings(c.left, 4000, n), zu = zeroCrossings(u.left, 4000, n), zd = zeroCrossings(d.left, 4000, n);
  CHECK_NEAR(zu / zc, std::pow(2.0, 2.0 / 12.0), 0.03);
  CHECK_NEAR(zd / zc, std::pow(2.0, -2.0 / 12.0), 0.03);
}

static void testTheModWheelMovesTheSourceItFeeds() {
  schema::PatchBlob p = defaultPatch();
  p.engine.mod0_source = static_cast<int32_t>(schema::ModSource::mod_wheel);
  p.engine.mod0_destination = static_cast<int32_t>(schema::ModDestination::pan);
  p.engine.mod0_amount = 100.0f;
  auto balance = [&](int wheel) {
    Host h;
    CHECK(h.instrument()->loadPatchBlob(&p, sizeof(p)));
    const Audio a = h.render({cc(0, 1, wheel), on(0, 60)}, 24000, 256);
    return rms(a.right, 12000, 24000) / (rms(a.left, 12000, 24000) + 1e-9);
  };
  CHECK_ABS(balance(0), 1.0, 0.3);  // wheel down: centred (the source is unipolar, 0 adds nothing)
  CHECK(balance(127) > 30.0);       // wheel up: hard right
}

static void testTheSustainPedalHoldsReleasedNotesUntilItIsLifted() {
  const size_t n = 96000;
  Host plain, pedal;
  const Audio released = plain.render({on(0, 60), off(12000, 60)}, n, 256);
  const Audio held = pedal.render({cc(0, 64, 127), on(0, 60), off(12000, 60), cc(60000, 64, 0)}, n, 256);
  CHECK(rms(released.left, 30000, 36000) < 1e-3);  // without the pedal the Init Patch has released by then
  CHECK(rms(held.left, 30000, 36000) > 0.01);       // with it the note is still sounding
  CHECK(rms(held.left, 90000, 96000) < 1e-3);       // lifted at 60000: released
  // A note played again while the pedal holds it is not cut by the old release.
  Host again;
  const Audio re = again.render({cc(0, 64, 127), on(0, 60), off(2000, 60), on(4000, 60), cc(30000, 64, 0)}, 48000, 256);
  CHECK(rms(re.left, 20000, 26000) > 0.01);
}

static void testAWildcardNoteOffAndAHostResetReleaseEverything() {
  Host h;
  const Audio a = h.render({on(0, 60), on(0, 64), off(12000, -1)}, 60000, 256);  // key -1 is CLAP's wildcard
  CHECK(rms(a.left, 6000, 12000) > 0.01);
  CHECK(rms(a.left, 50000, 60000) < 1e-3);
  // A reset lifts the pedal: the next note-off is not held.
  Host r;
  std::vector<float> l(256), rr(256);
  const Event down[] = {cc(0, 64, 127)};
  r.block(down, 1, 0, 256, l.data(), rr.data());
  r.plugin()->reset(r.plugin());
  const Event note[] = {on(0, 60), off(2000, 60)};
  Audio out;
  out.left.assign(60000, 0.0f);
  out.right.assign(60000, 0.0f);
  for (uint64_t at = 0; at < 60000 - 256; at += 256) r.block(note, 2, at, 256, out.left.data() + at, out.right.data() + at);
  CHECK(rms(out.left, 50000, 59000) < 1e-3);
}

// ---- block sizes and sample rates -------------------------------------------------------------------------------------
static void testTheOutputDoesNotDependOnTheHostBlockSize() {
  const std::vector<Event> events = {on(0, 48), on(0, 52), on(100, 55), cc(2000, 1, 80), bend(3000, 12000), off(30000, 52), off(33333, 48), off(33333, 55)};
  const uint64_t total = 60000;
  Host ref;
  const Audio reference = ref.render(events, total, 128);
  CHECK(finite(reference) && peak(reference.left, 0, total) > 0.01);
  // 1 is the smallest block, 1024 the core's maximum, 1025 one more; 4096 and 8192 are several core blocks, with events inside.
  for (const uint32_t block : {1u, 37u, 1000u, 1024u, 1025u, 1500u, 4096u, 8192u}) {
    Host h;
    const double d = maxDiff(reference, h.render(events, total, block));
    if (d != 0.0) std::fprintf(stderr, "block %u differs by %g\n", block, d);
    CHECK(d == 0.0);
  }
}

static void testEverySampleRateUpTo192kHzWorksAndOthersStayFinite() {
  for (const double sr : {44100.0, 48000.0, 88200.0, 96000.0, 176400.0, 192000.0}) {
    Host h(sr);
    CHECK(h.ok());
    const Audio a = h.render({on(0, 60)}, static_cast<uint64_t>(sr / 2), 480);
    CHECK(finite(a));
    CHECK(rms(a.left, static_cast<size_t>(sr / 4), static_cast<size_t>(sr / 2)) > 0.01);
  }
  // Outside the core's range the Plugin does not refuse to activate (hosts are validated from 1 kHz to 768 kHz): it plays at the nearest rate.
  for (const double sr : {8000.0, 22050.0, 384000.0, 768000.0}) {
    Host h(sr);
    CHECK(h.ok());
    const Audio a = h.render({on(0, 60)}, 24000, 480);
    CHECK(finite(a) && peak(a.left, 0, 24000) > 0.01);
  }
  CHECK(!Host(0.0).ok());
}

static void testTheAudioThreadNeverAllocates() {
  Host h(192000.0, 8192);
  std::vector<float> l(8192), r(8192);
  std::vector<Event> events;
  for (int n = 0; n < 40; ++n) events.push_back(on(10 + n, 30 + n));  // beyond the voice cap: stealing included
  events.push_back(cc(100, 1, 64));
  events.push_back(cc(100, 64, 127));
  events.push_back(bend(200, 4000));
  const Event* e = events.data();
  const long start = g_allocations;
  for (int b = 0; b < 30; ++b) {
    h.setTransport(120.0, b * 4.0, true);
    h.block(e, events.size(), 0, 8192, l.data(), r.data());  // 8 core blocks per host block
    h.block(nullptr, 0, 0, 7, l.data(), r.data());
    h.block(nullptr, 0, 0, 1, l.data(), r.data());
    if (b == 10) h.clearTransport();
  }
  CHECK(g_allocations == start);
}

// ---- the Plugin host's clock --------------------------------------------------------------------------------------------
static schema::PatchBlob arpPatch() {
  schema::PatchBlob p = defaultPatch();
  p.pattern.mode = static_cast<int32_t>(schema::PatternMode::arp);
  p.pattern.division = static_cast<int32_t>(schema::Division::d_1_16);
  return p;
}

// The times of the Pattern's note-ons, in frames, over one second of held notes at the host's tempo.
static std::vector<unsigned> stepTimes(double tempo, bool withNotes, bool playing = true) {
  Host h;
  const schema::PatchBlob arp = arpPatch();
  CHECK(h.instrument()->loadPatchBlob(&arp, sizeof(arp)));
  h.instrument()->seed(1);
  h.instrument()->engine().pattern().traceEnable(true);
  h.setTransport(tempo, 0.0, playing);
  std::vector<float> l(48000), r(48000);
  const Event notes[] = {on(0, 48), on(0, 52)};
  for (uint64_t at = 0; at < 48000; at += 480) {
    h.setTransport(tempo, static_cast<double>(at) / 48000.0 * tempo / 60.0, playing);
    h.block(withNotes ? notes : nullptr, withNotes ? 2 : 0, at, 480, l.data() + at, r.data() + at);
  }
  std::vector<unsigned> times;
  const auto& player = h.instrument()->engine().pattern();
  for (int i = 0; i < player.traceCount(); ++i)
    if (player.trace()[i].gate == 1) times.push_back(player.trace()[i].sample);
  return times;
}

static void testAPatternFollowsTheHostTempoFromHeldNotes() {
  const auto slow = stepTimes(60.0, true), fast = stepTimes(120.0, true);
  CHECK(slow.size() >= 3 && fast.size() >= 6);
  // 1/16 steps: 0.25 beat. At 60 BPM 12000 frames, at 120 BPM 6000.
  CHECK(slow.size() >= 2 && std::abs(static_cast<int>(slow[1] - slow[0]) - 12000) <= 48);
  CHECK(fast.size() >= 2 && std::abs(static_cast<int>(fast[1] - fast[0]) - 6000) <= 48);
}

static void testTheHostTransportNeverStartsAPatternOnItsOwn() {
  CHECK(stepTimes(120.0, false, true).empty());  // transport running, no notes: silent
  CHECK(!stepTimes(120.0, true, false).empty());  // notes with the transport stopped: the Pattern still plays them
}

// ---- instances --------------------------------------------------------------------------------------------------------
static void testInstancesDoNotShareState() {
  const std::vector<Event> a = {on(0, 48), off(20000, 48)}, b = {on(0, 67), on(3000, 71), off(25000, 67)};
  Host aloneA, aloneB;
  const Audio refA = aloneA.render(a, 40960, 128), refB = aloneB.render(b, 40960, 128);
  Host hostA, hostB;
  Audio outA, outB;
  outA.left.assign(40960, 0.0f); outA.right.assign(40960, 0.0f);
  outB = outA;
  for (uint64_t at = 0; at < 40960; at += 128) {  // interleaved block by block, at different sample rates would also be fine
    hostA.block(a.data(), a.size(), at, 128, outA.left.data() + at, outA.right.data() + at);
    hostB.block(b.data(), b.size(), at, 128, outB.left.data() + at, outB.right.data() + at);
  }
  CHECK(maxDiff(refA, outA) == 0.0);
  CHECK(maxDiff(refB, outB) == 0.0);
}

// ---- host parameters (docs/plugin-parameters.md: the ids are permanent, saved automation depends on them) ----------------
namespace {
enum : clap_id { kMacro1 = 0, kMacro2 = 1, kMacro3 = 2, kMacro4 = 3, kMorphPosition = 4, kOutputVolume = 5 };

int paramIdOf(const char* id) {
  for (const schema::ParamInfo& p : schema::kParams)
    if (std::strcmp(p.id, id) == 0) return p.num;
  return -1;
}

// A Patch whose Macro 1 lowers Osc A's level by up to 100 %, so that its position is heard.
schema::PatchBlob macroPatch() {
  schema::PatchBlob p = defaultPatch();
  p.macros[0].targets[0].param = paramIdOf("oscA.level");
  p.macros[0].targets[0].amount = -100.0f;
  p.macros[0].targetCount = 1;
  return p;
}

// The core's own render of the same Patch and note with Macro 1 at `position`: the oracle for the Plugin's Macro parameters.
Audio coreWithMacro(const schema::PatchBlob& patch, float position, size_t n) {
  Audio a;
  a.left.assign(n, 0.0f);
  a.right.assign(n, 0.0f);
  llm_init(48000.0f);
  std::memcpy(llm_patch_buffer(0), &patch, sizeof(patch));
  CHECK(llm_load_patch(0) == 0);
  llm_set_macro(0, position);
  llm_note_on(57, 100);
  for (size_t at = 0; at < n; at += 128) llm_process(a.left.data() + at, a.right.data() + at, 128);
  return a;
}

size_t count(const std::vector<testhost::OutEvent>& sent, uint16_t type, uint32_t id) {
  size_t n = 0;
  for (const auto& e : sent) n += e.type == type && e.id == id;
  return n;
}
}  // namespace

static void testTheSixParametersHaveTheirPermanentIds() {
  Host h;
  const clap_plugin_params* params = h.params();
  CHECK(params && params->count(h.plugin()) == 6);
  struct Row { clap_id id; const char* name; const char* module; double min, max, def; } rows[] = {
      {0, "Macro 1", "Macros", 0.0, 1.0, 0.0},         {1, "Macro 2", "Macros", 0.0, 1.0, 0.0},
      {2, "Macro 3", "Macros", 0.0, 1.0, 0.0},         {3, "Macro 4", "Macros", 0.0, 1.0, 0.0},
      {4, "Morph position", "Morph", 0.0, 1.0, 0.0},   {5, "Output volume", "Output", -60.0, 6.0, 0.0},
  };
  for (uint32_t i = 0; i < 6; ++i) {
    clap_param_info info;
    CHECK(params->get_info(h.plugin(), i, &info));
    CHECK(info.id == rows[i].id);
    CHECK(std::strcmp(info.name, rows[i].name) == 0);
    CHECK(std::strcmp(info.module, rows[i].module) == 0);
    CHECK(info.min_value == rows[i].min && info.max_value == rows[i].max && info.default_value == rows[i].def);
    CHECK((info.flags & CLAP_PARAM_IS_AUTOMATABLE) && !(info.flags & CLAP_PARAM_IS_STEPPED));
    double v = -1.0;
    CHECK(params->get_value(h.plugin(), info.id, &v) && v == rows[i].def);
  }
  clap_param_info info;
  CHECK(!params->get_info(h.plugin(), 6, &info));
  // the text round-trips
  char text[64];
  double back = 0.0;
  CHECK(params->value_to_text(h.plugin(), kOutputVolume, -6.0, text, sizeof(text)) && std::strcmp(text, "-6.0 dB") == 0);
  CHECK(params->text_to_value(h.plugin(), kOutputVolume, text, &back) && back == -6.0);
  CHECK(params->value_to_text(h.plugin(), kMacro1, 0.5, text, sizeof(text)) && std::strcmp(text, "50 %") == 0);
  CHECK(params->text_to_value(h.plugin(), kMacro1, text, &back) && back == 0.5);
}

static void testAutomatingAMacroMovesTheSoundLikeTheCoreDoes() {
  const size_t n = 24064;
  const schema::PatchBlob patch = macroPatch();
  for (float position : {0.0f, 0.5f, 1.0f}) {
    Host h;
    CHECK(h.instrument()->loadPatchBlob(&patch, sizeof(patch)));
    const Audio a = h.render({param(0, kMacro1, position), on(0, 57)}, n, 256);
    CHECK(maxDiff(a, coreWithMacro(patch, position, n)) == 0.0);
    CHECK(h.sent().empty());  // the host's own automation is never echoed back
  }
  Host h;  // and it is heard: the full position silences Osc A
  CHECK(h.instrument()->loadPatchBlob(&patch, sizeof(patch)));
  const Audio loud = h.render({param(0, kMacro1, 0.0), on(0, 57)}, n, 256);
  Host h2;
  CHECK(h2.instrument()->loadPatchBlob(&patch, sizeof(patch)));
  const Audio quiet = h2.render({param(0, kMacro1, 1.0), on(0, 57)}, n, 256);
  CHECK(rms(loud.left, 8000, n) > 0.01 && rms(quiet.left, 8000, n) < 1e-4);
}

static void testTheHostCanChangeAParameterWhileThePluginIsNotProcessing() {
  Host h;
  const Event events[] = {param(0, kMacro2, 0.25), param(0, kOutputVolume, -12.0)};
  h.flush(events, 2);
  double v = 0.0;
  CHECK(h.params()->get_value(h.plugin(), kMacro2, &v) && v == 0.25);
  CHECK(h.params()->get_value(h.plugin(), kOutputVolume, &v) && v == -12.0);
}

static void testCCs16To19MoveTheMacrosAndTellTheHost() {
  const size_t n = 96000;
  const schema::PatchBlob patch = macroPatch();
  Host viaCc, viaParam;
  CHECK(viaCc.instrument()->loadPatchBlob(&patch, sizeof(patch)));
  CHECK(viaParam.instrument()->loadPatchBlob(&patch, sizeof(patch)));
  // The CC picks the Macro up where it is (0), so the first message at 0 takes it and 127 follows (docs/input.md, Pickup).
  const Audio a = viaCc.render({cc(0, 16, 0), cc(0, 16, 127), on(0, 57), cc(1000, 16, 127)}, n, 256);
  const Audio b = viaParam.render({param(0, kMacro1, 1.0), on(0, 57)}, n, 256);
  CHECK(maxDiff(a, b) == 0.0);
  // the host hears about each move, inside one gesture that it can record, closed once the controller is still
  const auto& sent = viaCc.sent();
  CHECK(count(sent, CLAP_EVENT_PARAM_GESTURE_BEGIN, kMacro1) == 1);
  CHECK(count(sent, CLAP_EVENT_PARAM_VALUE, kMacro1) == 3);
  CHECK(count(sent, CLAP_EVENT_PARAM_GESTURE_END, kMacro1) == 1);
  CHECK(sent.size() == 5);
  CHECK(sent[0].type == CLAP_EVENT_PARAM_GESTURE_BEGIN && sent[0].frame == 0);
  CHECK(sent[1].type == CLAP_EVENT_PARAM_VALUE && sent[1].frame == 0 && sent[1].value == 0.0);
  CHECK(sent[2].type == CLAP_EVENT_PARAM_VALUE && sent[2].frame == 0 && sent[2].value == 1.0);
  CHECK(sent[3].type == CLAP_EVENT_PARAM_VALUE && sent[3].frame == 1000);
  CHECK(sent[4].type == CLAP_EVENT_PARAM_GESTURE_END && sent[4].frame > 1000 + 48000 / 10);
  double v = 0.0;
  CHECK(viaCc.params()->get_value(viaCc.plugin(), kMacro1, &v) && v == 1.0);
  // each of the four CCs has its own parameter, and the value is the CC's 0..127 over 127
  Host all;
  all.render({cc(0, 16, 0), cc(0, 17, 0), cc(0, 18, 0), cc(0, 19, 0), cc(1, 16, 0), cc(1, 17, 127), cc(1, 18, 64), cc(1, 19, 1)}, 4096, 256);
  const double want[4] = {0.0, 1.0, 64.0 / 127.0, 1.0 / 127.0};
  for (clap_id id = 0; id < 4; ++id) CHECK(all.params()->get_value(all.plugin(), id, &v) && v == want[id]);
  CHECK(count(all.sent(), CLAP_EVENT_PARAM_VALUE, 0) == 2);  // a move to the value it had is still reported: the DAW records the controller
}

static schema::PatchBlob morphPatchB();

static void testCC20MovesTheEngagedMorphPositionAndOtherCCsStayOutOfTheParameters() {
  Host h;
  const schema::PatchBlob b = morphPatchB();
  std::memcpy(h.instrument()->engine().patchBuffer(1), &b, sizeof(b));
  CHECK(h.instrument()->engine().loadPatch(1, static_cast<int>(sizeof(b))) == 0);
  CHECK(h.instrument()->engine().morphEngage() == 0);
  h.render({cc(0, 20, 0), cc(0, 20, 127), cc(10, 21, 100), cc(20, 15, 100), cc(30, 7, 50)}, 4096, 256);
  double v = 0.0;
  CHECK(h.params()->get_value(h.plugin(), kMorphPosition, &v) && v == 1.0);
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMorphPosition) == 2);
  size_t values = 0;
  for (const auto& e : h.sent()) values += e.type == CLAP_EVENT_PARAM_VALUE;
  CHECK(values == 2);
}

// ---- MIDI bindings, pickup and learn (docs/input.md, docs/plugin-midi.md) -------------------------------------------------
static double paramValue(Host& h, clap_id id) {
  double v = -1.0;
  h.params()->get_value(h.plugin(), id, &v);
  return v;
}

static void testABoundCCIsIgnoredUntilTheControllerCrossesTheMacroAndThenFollowsIt() {
  Host h;
  // Macro 1 stands at 0.5. A controller at 10/127 is far from it: nothing moves and the host is told nothing.
  h.render({param(0, kMacro1, 0.5), cc(10, 16, 10)}, 256, 256);
  CHECK(paramValue(h, kMacro1) == 0.5);
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro1) == 0 && count(h.sent(), CLAP_EVENT_PARAM_GESTURE_BEGIN, kMacro1) == 0);
  // It crosses 0.5 with the next message: the Macro takes the controller's value, and follows from then on.
  h.render({cc(300, 16, 100)}, 512, 256);
  CHECK(paramValue(h, kMacro1) == 100.0 / 127.0);
  h.render({cc(600, 16, 120)}, 768, 256);
  CHECK(paramValue(h, kMacro1) == 120.0 / 127.0);
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro1) == 2);
  // Automation (or the window) moves the Macro: the pickup is armed again, and a controller on the far side is ignored.
  h.render({param(800, kMacro1, 0.2), cc(900, 16, 121)}, 1024, 256);
  CHECK(paramValue(h, kMacro1) == 0.2);
  h.render({cc(1100, 16, 20)}, 1280, 256);  // 20/127 is below 0.2: crossed
  CHECK(paramValue(h, kMacro1) == 20.0 / 127.0);
}

static void testACCStartingExactlyOnTheMacroPicksItUpAtOnce() {
  Host h;
  h.render({cc(0, 17, 0)}, 256, 256);  // the Macro is at 0 and so is the controller
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro2) == 1);
}

static void testTheBindingsAreOneCCPerTargetAndRebindingMovesTheControl() {
  Host h;
  const int custom[5] = {30, 17, -1, 19, 21};  // Macro 1 on CC 30, Macro 3 unbound, Morph position on CC 21
  h.instrument()->setMidiBindings(custom);
  h.render({cc(0, 30, 0), cc(1, 30, 64), cc(2, 16, 0), cc(3, 18, 0), cc(4, 18, 90)}, 256, 256);
  CHECK(paramValue(h, kMacro1) == 64.0 / 127.0);  // CC 30 drives Macro 1; the old CC 16 no longer does
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro1) == 2);
  CHECK(paramValue(h, kMacro3) == 0.0 && count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro3) == 0);  // unbound
  // A binding that is reserved, out of range, or already taken is dropped; the rest stand.
  const int bad[5] = {1, 200, 33, 33, 64};
  h.instrument()->setMidiBindings(bad);
  h.clearSent();
  h.render({cc(300, 1, 0), cc(301, 33, 0), cc(302, 33, 5)}, 512, 256);
  CHECK(paramValue(h, kMacro3) == 5.0 / 127.0 && count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro3) == 2);  // 33 is the first claim: Macro 3
  CHECK(count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro4) == 0 && paramValue(h, kMacro2) == 0.0);
}

static void testACCBoundToTheMorphPositionIsIgnoredWhileMorphIsNotEngaged() {
  Host h;
  h.render({cc(0, 20, 0), cc(1, 20, 127)}, 256, 256);
  CHECK(paramValue(h, kMorphPosition) == 0.0 && count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMorphPosition) == 0);
  CHECK(!h.instrument()->engine().morphEngaged());
}

static void testLearnTakesTheFirstFreeCCForTheArmedTargetAndExplainsAReservedOne() {
  Host h;
  h.instrument()->armLearn(2);  // Macro 3
  h.render({param(0, kMacro3, 0.5), cc(10, 64, 127), cc(20, 40, 90), cc(30, 41, 10)}, 256, 256);
  otomancer::Instrument::LearnEvent e;
  CHECK(h.instrument()->takeLearnEvent(e) && e.cc == 40 && e.target == 2 && !e.reserved);  // the reserved CC left a message which the CC 40 replaced
  CHECK(!h.instrument()->takeLearnEvent(e));
  CHECK(paramValue(h, kMacro3) == 0.5 && count(h.sent(), CLAP_EVENT_PARAM_VALUE, kMacro3) == 0);  // learning drives nothing
  // Armed once only: CC 41 did nothing, and CC 64 kept its fixed meaning (the sustain pedal) while learning.
  h.instrument()->armLearn(0);
  h.render({cc(300, 64, 127)}, 512, 256);
  CHECK(h.instrument()->takeLearnEvent(e) && e.reserved && e.cc == 64 && e.target == 0);
  h.render({cc(310, 1, 0)}, 768, 256);  // still armed: the mod wheel is explained too
  CHECK(h.instrument()->takeLearnEvent(e) && e.reserved && e.cc == 1);
  h.instrument()->armLearn(-1);  // cancelled: the next CC is just an unbound CC
  h.render({cc(600, 50, 10)}, 1024, 256);
  CHECK(!h.instrument()->takeLearnEvent(e));
}

static void testTheCCThatLearnBoundIsPickedUpFromWhereItWas() {
  Host h;
  h.instrument()->armLearn(2);
  h.render({param(0, kMacro3, 0.5), cc(10, 40, 90)}, 256, 256);  // the controller is at 90/127 = 0.71
  otomancer::Instrument::LearnEvent e;
  CHECK(h.instrument()->takeLearnEvent(e));
  const int bound[5] = {16, 17, 40, 19, 20};
  h.instrument()->setMidiBindings(bound);  // what the window's write to the settings file ends in
  h.render({cc(300, 40, 50)}, 512, 256);  // 0.39 crosses 0.5 from the learned position: picked up at once
  CHECK(paramValue(h, kMacro3) == 50.0 / 127.0);
}


static void testTheOutputVolumeScalesTheSoundAndMinusSixtyIsSilence() {
  const size_t n = 24000;
  Host unity, half, mute, boost;
  const Audio u = unity.render({on(0, 57)}, n, 256);
  const Audio u0 = Host().render({param(0, kOutputVolume, 0.0), on(0, 57)}, n, 256);
  CHECK(maxDiff(u, u0) == 0.0);  // 0 dB is the default and changes nothing, bit for bit
  const Audio hf = half.render({param(0, kOutputVolume, -20.0 * std::log10(2.0)), on(0, 57)}, n, 256);
  CHECK_NEAR(peak(hf.left, 12000, n) / peak(u.left, 12000, n), 0.5, 0.005);  // the gain has settled by then
  const Audio m = mute.render({param(0, kOutputVolume, -60.0), on(0, 57)}, n, 256);
  CHECK(peak(m.left, 12000, n) == 0.0 && peak(m.right, 12000, n) == 0.0);
  const Audio bo = boost.render({param(0, kOutputVolume, 6.0), on(0, 57)}, n, 256);
  CHECK_NEAR(peak(bo.left, 12000, n) / peak(u.left, 12000, n), std::pow(10.0, 6.0 / 20.0), 0.01);
  // a change moves the gain over a few milliseconds instead of stepping: no jump between two samples
  Host ramp;
  const Audio r = ramp.render({on(0, 57), param(12000, kOutputVolume, -60.0)}, n, 256);
  double step = 0.0, natural = 0.0;
  for (size_t i = 12001; i < n; ++i) {
    step = std::fmax(step, std::fabs(r.left[i] - r.left[i - 1]));
    natural = std::fmax(natural, std::fabs(u.left[i] - u.left[i - 1]));
  }
  CHECK(step <= natural * 1.01);
}

static schema::PatchBlob morphPatchB() {
  schema::PatchBlob b = defaultPatch();
  b.engine.oscA_level = 0.0f;  // B is silent: an engaged Morph at 1 is silence
  return b;
}

static void testTheMorphPositionDoesNothingWhileMorphIsNotEngagedAndNeverEngagesIt() {
  const size_t n = 24064;
  Host plain, automated, withB;
  const Audio ref = plain.render({on(0, 57)}, n, 256);
  const Audio a = automated.render({param(0, kMorphPosition, 1.0), on(0, 57)}, n, 256);
  CHECK(maxDiff(ref, a) == 0.0);
  CHECK(!automated.instrument()->engine().morphEngaged());
  // a Patch B is loaded, Morph is still off: the position is still ignored and does not engage it
  const schema::PatchBlob b = morphPatchB();
  std::memcpy(withB.instrument()->engine().patchBuffer(1), &b, sizeof(b));
  CHECK(withB.instrument()->engine().loadPatch(1, static_cast<int>(sizeof(b))) == 0);
  const Audio c = withB.render({on(0, 57), param(0, kMorphPosition, 1.0), cc(10, 20, 127)}, n, 256);
  CHECK(maxDiff(ref, c) == 0.0);
  CHECK(!withB.instrument()->engine().morphEngaged());
}

static void testTheMorphPositionMovesAnEngagedMorphAndLeavesItEngaged() {
  const size_t n = 48000;
  Host h;
  const schema::PatchBlob b = morphPatchB();
  std::memcpy(h.instrument()->engine().patchBuffer(1), &b, sizeof(b));
  CHECK(h.instrument()->engine().loadPatch(1, static_cast<int>(sizeof(b))) == 0);
  CHECK(h.instrument()->engine().morphEngage() == 0);
  const Audio a = h.render({on(0, 57), param(2000, kMorphPosition, 1.0)}, n, 256);
  CHECK(rms(a.left, 1000, 2000) > 0.01);   // still all A
  CHECK(rms(a.left, 40000, n) < 1e-4);     // all B, which is silent
  CHECK(h.instrument()->engine().morphEngaged());
  // and from the controller
  Host h2;
  std::memcpy(h2.instrument()->engine().patchBuffer(1), &b, sizeof(b));
  CHECK(h2.instrument()->engine().loadPatch(1, static_cast<int>(sizeof(b))) == 0);
  CHECK(h2.instrument()->engine().morphEngage() == 0);
  const Audio c = h2.render({on(0, 57), cc(1000, 20, 0), cc(2000, 20, 127)}, n, 256);
  CHECK(maxDiff(a, c) == 0.0);
  CHECK(h2.instrument()->engine().morphEngaged());
}

static void testMacroNamesFollowThePatchWhereTheHostCanRename() {
  const char* names[4] = {"Lunar dust", "Squirrel chatter", "Dune wind", "Cold orbit"};
  Host h;  // a host with the params extension
  h.setMacroNames(names);
  CHECK(h.rescanFlags() & CLAP_PARAM_RESCAN_INFO);
  CHECK(h.rescanFlags() & CLAP_PARAM_RESCAN_TEXT);
  for (uint32_t i = 0; i < 4; ++i) {
    clap_param_info info;
    CHECK(h.params()->get_info(h.plugin(), i, &info) && std::strcmp(info.name, names[i]) == 0);
    CHECK(info.id == i);  // the id never changes with the name
  }
  clap_param_info info;
  CHECK(h.params()->get_info(h.plugin(), 4, &info) && std::strcmp(info.name, "Morph position") == 0);
  // an empty name, a long one and one with a multi-byte character at the cut are kept valid
  const char* odd[4] = {"", "A very long name for a Macro that goes on and on beyond any buffer of the host, really", "Ni\xC3\xB1o", nullptr};
  h.setMacroNames(odd);
  CHECK(h.params()->get_info(h.plugin(), 0, &info) && std::strcmp(info.name, "Macro 1") == 0);
  CHECK(h.params()->get_info(h.plugin(), 1, &info) && std::strlen(info.name) > 0 && std::strlen(info.name) < CLAP_NAME_SIZE);
  CHECK(h.params()->get_info(h.plugin(), 3, &info) && std::strcmp(info.name, "Macro 4") == 0);
  // a host without the extension cannot be told: the names stay "Macro 1" to "Macro 4"
  Host plain(48000.0, 8192, false);
  plain.setMacroNames(names);
  CHECK(plain.rescanFlags() == 0);
  for (uint32_t i = 0; i < 4; ++i) {
    char want[16];
    std::snprintf(want, sizeof(want), "Macro %u", i + 1);
    CHECK(plain.params()->get_info(plain.plugin(), i, &info) && std::strcmp(info.name, want) == 0);
  }
}

static void testParameterEventsAndOutputEventsNeverAllocate() {
  Host h(48000.0, 8192);
  std::vector<float> l(4096), r(4096);
  const schema::PatchBlob patch = macroPatch();
  CHECK(h.instrument()->loadPatchBlob(&patch, sizeof(patch)));
  std::vector<Event> events = {on(0, 57), param(10, kMacro1, 0.7), param(20, kOutputVolume, -3.0), cc(30, 16, 100), cc(40, 20, 3), param(50, kMorphPosition, 0.2)};
  const long start = g_allocations;
  for (int b = 0; b < 40; ++b) {
    h.clearSent();
    h.block(events.data(), events.size(), 0, 4096, l.data(), r.data());
  }
  CHECK(g_allocations == start);
}

// ---- project state (ADR 0003) ---------------------------------------------------------------------------------------
namespace {
const char* const kJsonA = "{ \"name\": \"Lunar \xC3\xA8 Squirrels\",\n  \"provenance\": {\"prompt\": \"a \\\"dusty\\\" pad\"} }  ";
const char* const kJsonB = "{\"name\":\"B\"}";

schema::PatchBlob otherPatch() {
  schema::PatchBlob p = defaultPatch();
  p.engine.filter_cutoff = 900.0f;
  p.engine.oscA_octave = 1;
  return p;
}

// An instrument holding what a project would: Patch A and B with their JSON and names, Morph engaged, positions moved.
void fillProject(Host& h) {
  otomancer::Instrument* in = h.instrument();
  const schema::PatchBlob a = macroPatch(), b = otherPatch();
  const char* names[4] = {"Squirrel chatter", "", "Moon", "Dust"};
  CHECK(in->setPatch(0, &a, sizeof(a), kJsonA, names));
  CHECK(in->setPatch(1, &b, sizeof(b), kJsonB, nullptr));
  in->setParam(kMacro1, 0.4);
  in->setParam(kMacro3, 0.9);
  in->setParam(kMorphPosition, 0.35);
  in->setParam(kOutputVolume, -4.5);
  CHECK(in->setMorphEngaged(true));
}
const std::vector<Event> kPhrase = {on(0, 57), on(3000, 64), off(30000, 57), on(31000, 60)};
}  // namespace

static void testAReopenedProjectSoundsTheSameAndKeepsItsPatchesJsonAndParameters() {
  const size_t n = 48000;
  Host original;
  fillProject(original);
  std::vector<uint8_t> state;
  CHECK(original.saveState(state) && !state.empty());

  Host reopened;  // a new instance, as on another machine: nothing but the bytes
  CHECK(reopened.loadState(state));
  CHECK(maxDiffFrom(original.render(kPhrase, n, 256), reopened.render(kPhrase, n, 128), 600) == 0.0);
  CHECK(reopened.instrument()->engine().morphEngaged());
  otomancer::Instrument* in = reopened.instrument();
  CHECK(in->patchJson(0) == kJsonA && in->patchJson(1) == kJsonB);  // the JSON travels untouched
  double v = 0.0;
  const double want[6] = {0.4, 0.0, 0.9, 0.0, 0.35, -4.5};
  for (clap_id id = 0; id < 6; ++id) CHECK(reopened.params()->get_value(reopened.plugin(), id, &v) && v == want[id]);
  // the Macro names follow the Patch where the host can rename
  clap_param_info info;
  CHECK(reopened.params()->get_info(reopened.plugin(), 0, &info) && std::strcmp(info.name, "Squirrel chatter") == 0);
  CHECK(reopened.params()->get_info(reopened.plugin(), 1, &info) && std::strcmp(info.name, "Macro 2") == 0);
  CHECK(reopened.params()->get_info(reopened.plugin(), 3, &info) && std::strcmp(info.name, "Dust") == 0);
  // and the state is the same bytes again: saving is deterministic
  std::vector<uint8_t> again;
  CHECK(reopened.saveState(again) && again == state);
  // a host that moves the bytes a few at a time gets the same
  std::vector<uint8_t> small;
  CHECK(original.saveState(small, 7) && small == state);
  Host slow;
  CHECK(slow.loadState(state, 5));
  CHECK(slow.instrument()->patchJson(0) == kJsonA);
}

static void testAFreshInstanceSavesTheDefaultAndRestoresIt() {
  Host fresh;
  std::vector<uint8_t> state;
  CHECK(fresh.saveState(state));
  Host other;
  fillProject(other);
  CHECK(other.loadState(state));  // loading over a configured instance replaces it
  CHECK(maxDiff(fresh.render(kPhrase, 24000, 256), other.render(kPhrase, 24000, 256)) == 0.0);
  CHECK(other.instrument()->patchJson(0).empty() && !other.instrument()->engine().morphEngaged());
}

static void testStateLoadedBeforeActivationAndKeptAcrossReactivation() {
  Host original;
  fillProject(original);
  std::vector<uint8_t> state;
  CHECK(original.saveState(state));
  const Audio want = original.render(kPhrase, 24000, 256);
  Host late(48000.0, 8192, true, false);  // the host loads the state, then activates
  CHECK(late.loadState(state));
  CHECK(late.activate());
  CHECK(maxDiffFrom(want, late.render(kPhrase, 24000, 256), 600) == 0.0);
  // a new activation (the host changed something) rebuilds the Engine: the project stays
  late.deactivate();
  CHECK(late.activate());
  CHECK(maxDiffFrom(want, late.render(kPhrase, 24000, 256), 600) == 0.0);
  std::vector<uint8_t> again;
  CHECK(late.saveState(again) && again == state);
}

static void testStateWithoutAPatchBKeepsMorphOffAndANewerStateStillLoads() {
  Host a;
  const schema::PatchBlob p = macroPatch();
  CHECK(a.instrument()->setPatch(0, &p, sizeof(p), "{}", nullptr));
  CHECK(!a.instrument()->setMorphEngaged(true));  // no Patch B: nothing to blend
  std::vector<uint8_t> state;
  CHECK(a.saveState(state));
  // fields appended by a later version of the state are ignored, and the version number may be higher
  std::vector<uint8_t> newer = state;
  newer[4] = 9;
  for (int i = 0; i < 40; ++i) newer.push_back(static_cast<uint8_t>(i));
  Host b;
  CHECK(b.loadState(newer));
  CHECK(!b.instrument()->engine().morphEngaged());
  CHECK(maxDiff(a.render(kPhrase, 24000, 256), b.render(kPhrase, 24000, 256)) == 0.0);
}

static void testAStateThatIsDamagedIsRefusedAndChangesNothing() {
  Host good;
  fillProject(good);
  std::vector<uint8_t> state;
  CHECK(good.saveState(state));
  Host h;
  const schema::PatchBlob mine = otherPatch();
  CHECK(h.instrument()->setPatch(0, &mine, sizeof(mine), "{\"mine\":1}", nullptr));
  std::vector<uint8_t> before;
  CHECK(h.saveState(before));
  auto refused = [&](const std::vector<uint8_t>& bytes) {
    std::vector<uint8_t> after;
    return !h.loadState(bytes) && h.saveState(after) && after == before;
  };
  CHECK(refused({}));
  CHECK(refused({'O', 'T', 'M'}));
  for (size_t cut = 0; cut < state.size(); ++cut) {  // every proper prefix is damaged
    if (!refused(std::vector<uint8_t>(state.begin(), state.begin() + static_cast<long>(cut)))) {
      CHECK(false);
      break;
    }
  }
  std::vector<uint8_t> wrongMagic = state;
  wrongMagic[0] = 'X';
  CHECK(refused(wrongMagic));
  std::vector<uint8_t> noVersion = state;
  noVersion[4] = noVersion[5] = noVersion[6] = noVersion[7] = 0;
  CHECK(refused(noVersion));
  // a Patch blob that is not a Patch of this schema: the first blob's length is at 4 (magic) + 4 + 4 + 48 (six doubles)
  const size_t lenAt = 4 + 4 + 4 + 48;
  std::vector<uint8_t> shortBlob = state;
  shortBlob[lenAt] -= 4;
  CHECK(refused(shortBlob));
  std::vector<uint8_t> hugeLength = state;
  hugeLength[lenAt + 3] = 0x7F;
  CHECK(refused(hugeLength));
  std::vector<uint8_t> nanParam = state;
  for (int i = 0; i < 8; ++i) nanParam[12 + static_cast<size_t>(i)] = 0xFF;  // Macro 1 is a NaN
  CHECK(refused(nanParam));
}

static void testLoadingAStateWhileProcessingTakesEffectWithoutAllocatingOnTheAudioThread() {
  Host original;
  fillProject(original);
  std::vector<uint8_t> state;
  CHECK(original.saveState(state));
  Host h;
  std::vector<float> l(256), r(256);
  h.block(nullptr, 0, 0, 256, l.data(), r.data());
  CHECK(h.loadState(state));  // while the Plugin is active: applied by the audio thread at the next block
  const long start = g_allocations;
  h.block(kPhrase.data(), kPhrase.size(), 0, 256, l.data(), r.data());
  CHECK(g_allocations == start);
  CHECK(h.instrument()->engine().morphEngaged());
  CHECK(rms(l, 0, 256) > 0.0);
}

static void testAPatchBlobIsAcceptedOnlyWhenTheCoreAcceptsIt() {
  Host h;
  const schema::PatchBlob p = macroPatch();
  CHECK(!h.instrument()->setPatch(0, &p, sizeof(p) - 4, "", nullptr));  // shorter than its own schemaVersion
  CHECK(!h.instrument()->setPatch(2, &p, sizeof(p), "", nullptr));      // there are two slots
  std::vector<unsigned char> big(sizeof(p) + 8, 0);
  CHECK(!h.instrument()->setPatch(0, big.data(), big.size(), "", nullptr));
  schema::PatchBlob newer = p;
  newer.schemaVersion = schema::kSchemaVersion + 1;
  CHECK(!h.instrument()->setPatch(0, &newer, sizeof(newer), "", nullptr));
  CHECK(h.instrument()->setPatch(0, &p, sizeof(p), "", nullptr));
}


// ---- Factory Patches in the host's preset browser (docs/plugin-presets.md) -------------------------------------------------
namespace {
struct Found {
  std::string name, loadKey, soundpack;
  uint32_t flags = 0;
  bool forThisPlugin = false;
  int pluginIds = 0;
};
// What a host's indexer collects from the Plugin's preset-discovery provider.
struct Crawl {
  clap_preset_discovery_indexer indexer{};
  clap_preset_discovery_metadata_receiver receiver{};
  std::vector<clap_preset_discovery_location> locations;
  std::vector<std::string> locationNames;
  std::vector<std::string> soundpacks;
  int filetypes = 0, errors = 0;
  std::vector<Found> presets;
  uint32_t kindOfCurrentCall = 0;
  const char* locationOfCurrentCall = nullptr;

  Crawl() {
    indexer.clap_version = CLAP_VERSION;
    indexer.name = "test indexer";
    indexer.indexer_data = this;
    indexer.declare_filetype = [](const clap_preset_discovery_indexer* i, const clap_preset_discovery_filetype*) {
      ++static_cast<Crawl*>(i->indexer_data)->filetypes;
      return true;
    };
    indexer.declare_location = [](const clap_preset_discovery_indexer* i, const clap_preset_discovery_location* l) {
      Crawl* c = static_cast<Crawl*>(i->indexer_data);
      c->locations.push_back(*l);
      c->locationNames.push_back(l->name ? l->name : "");
      return true;
    };
    indexer.declare_soundpack = [](const clap_preset_discovery_indexer* i, const clap_preset_discovery_soundpack* sp) {
      static_cast<Crawl*>(i->indexer_data)->soundpacks.push_back(sp->id);
      return true;
    };
    indexer.get_extension = [](const clap_preset_discovery_indexer*, const char*) -> const void* { return nullptr; };
    receiver.receiver_data = this;
    receiver.on_error = [](const clap_preset_discovery_metadata_receiver* r, int32_t, const char*) { ++static_cast<Crawl*>(r->receiver_data)->errors; };
    receiver.begin_preset = [](const clap_preset_discovery_metadata_receiver* r, const char* name, const char* key) {
      Found f;
      f.name = name ? name : "";
      f.loadKey = key ? key : "";
      static_cast<Crawl*>(r->receiver_data)->presets.push_back(f);
      return true;
    };
    receiver.add_plugin_id = [](const clap_preset_discovery_metadata_receiver* r, const clap_universal_plugin_id* id) {
      Found& f = static_cast<Crawl*>(r->receiver_data)->presets.back();
      ++f.pluginIds;
      f.forThisPlugin |= std::strcmp(id->abi, "clap") == 0 && std::strcmp(id->id, "app.otomancer.otomancer") == 0;
    };
    receiver.set_soundpack_id = [](const clap_preset_discovery_metadata_receiver* r, const char* id) { static_cast<Crawl*>(r->receiver_data)->presets.back().soundpack = id; };
    receiver.set_flags = [](const clap_preset_discovery_metadata_receiver* r, uint32_t flags) { static_cast<Crawl*>(r->receiver_data)->presets.back().flags = flags; };
    receiver.add_creator = [](const clap_preset_discovery_metadata_receiver*, const char*) {};
    receiver.set_description = [](const clap_preset_discovery_metadata_receiver*, const char*) {};
    receiver.set_timestamps = [](const clap_preset_discovery_metadata_receiver*, clap_timestamp, clap_timestamp) {};
    receiver.add_feature = [](const clap_preset_discovery_metadata_receiver*, const char*) {};
    receiver.add_extra_info = [](const clap_preset_discovery_metadata_receiver*, const char*, const char*) {};
  }

  // Runs the whole indexing process against the Plugin's preset-discovery factory, as a host does at scan time.
  bool run() {
    otomancer_entry_init("");
    const auto* factory = static_cast<const clap_preset_discovery_factory*>(otomancer_entry_get_factory(CLAP_PRESET_DISCOVERY_FACTORY_ID));
    if (!factory || factory->count(factory) != 1) return false;
    const clap_preset_discovery_provider_descriptor* d = factory->get_descriptor(factory, 0);
    if (!d || !d->id || !d->name) return false;
    const clap_preset_discovery_provider* provider = factory->create(factory, &indexer, d->id);
    if (!provider || !provider->init(provider)) return false;
    for (const auto& l : locations) provider->get_metadata(provider, l.kind, l.location, &receiver);
    provider->destroy(provider);
    otomancer_entry_deinit();
    return true;
  }
};
}  // namespace

static void testTheHostsPresetBrowserListsTheFactoryPatchesAndNothingElse() {
  Crawl c;
  CHECK(c.run());
  // one location, inside the Plugin, factory content: no folder on disk, so no User Library entry can be listed
  CHECK(c.locations.size() == 1);
  CHECK(c.locations[0].kind == CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN && c.locations[0].location == nullptr);
  CHECK(c.locations[0].flags & CLAP_PRESET_DISCOVERY_IS_FACTORY_CONTENT);
  CHECK(!(c.locations[0].flags & CLAP_PRESET_DISCOVERY_IS_USER_CONTENT));
  CHECK(c.errors == 0);
  CHECK(c.presets.size() == 25);  // the 25 Factory Patches of content/factory
  std::vector<std::string> names, keys;
  for (const Found& f : c.presets) {
    CHECK(f.forThisPlugin && f.pluginIds == 1);
    CHECK(!f.name.empty() && !f.loadKey.empty());
    for (char ch : f.name) CHECK(static_cast<unsigned char>(ch) >= 0x20 && static_cast<unsigned char>(ch) < 0x7F);  // English names
    CHECK(f.soundpack == "factory");
    names.push_back(f.name);
    keys.push_back(f.loadKey);
  }
  std::sort(names.begin(), names.end());
  std::sort(keys.begin(), keys.end());
  CHECK(std::adjacent_find(names.begin(), names.end()) == names.end());
  CHECK(std::adjacent_find(keys.begin(), keys.end()) == keys.end());
  CHECK(std::binary_search(names.begin(), names.end(), std::string("Glacier Pad")));
  CHECK(std::binary_search(keys.begin(), keys.end(), std::string("factory:glacier-pad")));
  CHECK(c.soundpacks.size() == 1 && c.soundpacks[0] == "factory");
}

static void testLoadingAFactoryPresetSetsPatchAAndItsMacrosAndLeavesTheRestOfTheProject() {
  Host h;
  otomancer::Instrument* in = h.instrument();
  CHECK(h.presetLoadExt() != nullptr);
  // a project in progress: Patch A and B, Morph engaged, Macros moved, volume lowered
  fillProject(h);
  CHECK(in->param(kMacro1) == 0.4 && in->param(kMacro3) == 0.9);
  h.clearSent();
  CHECK(h.loadPreset("factory:glacier-pad"));
  CHECK(h.presetsLoaded() == 1 && h.presetErrors() == 0);
  CHECK(in->patchJson(0).find("\"Glacier Pad\"") != std::string::npos);
  CHECK(in->macroName(0) == "Thaw" && in->macroName(3) == "Dawn");
  // the Patch's own Macro positions (all 0 in this Patch), as a Patch load does in the web app
  for (clap_id id = kMacro1; id <= kMacro4; ++id) CHECK(in->param(id) == 0.0);
  // and the rest of the project stays: Patch B, Morph, its position, the output volume
  CHECK(in->patchJson(1) == kJsonB);
  CHECK(in->param(kMorphPosition) == 0.35 && in->param(kOutputVolume) == -4.5);
  CHECK(h.rescanFlags() & CLAP_PARAM_RESCAN_VALUES);
  clap_param_info info;
  CHECK(h.params()->get_info(h.plugin(), 0, &info) && std::strcmp(info.name, "Thaw") == 0);
  h.render(kPhrase, 4800, 256);  // the Engine takes it at the next block
  CHECK(in->engine().morphEngaged());
}

static void testAFactoryPresetSoundsLikeTheSameStateLoadedAsAProject() {
  size_t count = 0;
  const otomancer::FactoryPreset* presets = otomancer::factoryPresets(&count);
  CHECK(count == 25);
  for (size_t i = 0; i < count; i += 6) {  // a spread of the 25, to keep the test quick
    Host viaPreset, viaState;
    CHECK(viaPreset.loadPreset(presets[i].loadKey));
    CHECK(viaState.loadState(std::vector<uint8_t>(presets[i].state, presets[i].state + presets[i].size)));
    CHECK(maxDiff(viaPreset.render(kPhrase, 24000, 512), viaState.render(kPhrase, 24000, 512)) == 0.0);
  }
}

static void testAPresetTheHostAsksForThatThePluginDoesNotHaveIsRefusedAndChangesNothing() {
  Host h;
  fillProject(h);
  std::vector<uint8_t> before, after;
  CHECK(h.saveState(before));
  CHECK(!h.loadPreset("factory:no-such-patch"));
  CHECK(!h.loadPreset(nullptr));
  CHECK(!h.loadPreset(""));
  CHECK(!h.loadPreset("factory:glacier-pad", CLAP_PRESET_DISCOVERY_LOCATION_FILE, "/home/user/.local/share/Otomancer/Library/x.json"));
  CHECK(!h.loadPreset("factory:glacier-pad", CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN, "/some/file"));  // the location of a plugin preset is null
  CHECK(h.presetsLoaded() == 0 && h.presetErrors() == 5);  // the host is told
  CHECK(h.saveState(after) && after == before);
}

static void testLoadingAFactoryPresetWhileProcessingNeverAllocatesOnTheAudioThread() {
  Host h;
  std::vector<float> l(256), r(256);
  h.block(nullptr, 0, 0, 256, l.data(), r.data());
  CHECK(h.loadPreset("factory:cloud-bells"));
  const long start = g_allocations;
  h.block(kPhrase.data(), kPhrase.size(), 0, 256, l.data(), r.data());
  CHECK(g_allocations == start);
  CHECK(rms(l, 0, 256) > 0.0);
}

int main() {
  // never the developer's own settings
  const std::string dataHome = (std::filesystem::temp_directory_path() / ("otomancer_plugin_test_" + std::to_string(getpid()))).string();
#if defined(_WIN32)
  _putenv_s("APPDATA", dataHome.c_str());
#else
  setenv("XDG_DATA_HOME", dataHome.c_str(), 1);
#endif
  testIdentityIsTheOneOfADR0006();
  testThePluginTakesNotesAndReturnsStereoAudioOnly();
  testANoteFromTheHostSoundsFromItsFrameAndFallsSilentAfterItsRelease();
  testMidiNotesWorkLikeClapNotes();
  testPitchBendUsesTheFull14BitRangeAndTheCentreIsNoBend();
  testTheModWheelMovesTheSourceItFeeds();
  testTheSustainPedalHoldsReleasedNotesUntilItIsLifted();
  testAWildcardNoteOffAndAHostResetReleaseEverything();
  testTheOutputDoesNotDependOnTheHostBlockSize();
  testEverySampleRateUpTo192kHzWorksAndOthersStayFinite();
  testTheAudioThreadNeverAllocates();
  testAPatternFollowsTheHostTempoFromHeldNotes();
  testTheHostTransportNeverStartsAPatternOnItsOwn();
  testInstancesDoNotShareState();
  testTheSixParametersHaveTheirPermanentIds();
  testAutomatingAMacroMovesTheSoundLikeTheCoreDoes();
  testTheHostCanChangeAParameterWhileThePluginIsNotProcessing();
  testCCs16To19MoveTheMacrosAndTellTheHost();
  testCC20MovesTheEngagedMorphPositionAndOtherCCsStayOutOfTheParameters();
  testABoundCCIsIgnoredUntilTheControllerCrossesTheMacroAndThenFollowsIt();
  testACCStartingExactlyOnTheMacroPicksItUpAtOnce();
  testTheBindingsAreOneCCPerTargetAndRebindingMovesTheControl();
  testACCBoundToTheMorphPositionIsIgnoredWhileMorphIsNotEngaged();
  testLearnTakesTheFirstFreeCCForTheArmedTargetAndExplainsAReservedOne();
  testTheCCThatLearnBoundIsPickedUpFromWhereItWas();
  testTheOutputVolumeScalesTheSoundAndMinusSixtyIsSilence();
  testTheMorphPositionDoesNothingWhileMorphIsNotEngagedAndNeverEngagesIt();
  testTheMorphPositionMovesAnEngagedMorphAndLeavesItEngaged();
  testMacroNamesFollowThePatchWhereTheHostCanRename();
  testParameterEventsAndOutputEventsNeverAllocate();
  testAReopenedProjectSoundsTheSameAndKeepsItsPatchesJsonAndParameters();
  testAFreshInstanceSavesTheDefaultAndRestoresIt();
  testStateLoadedBeforeActivationAndKeptAcrossReactivation();
  testStateWithoutAPatchBKeepsMorphOffAndANewerStateStillLoads();
  testAStateThatIsDamagedIsRefusedAndChangesNothing();
  testLoadingAStateWhileProcessingTakesEffectWithoutAllocatingOnTheAudioThread();
  testAPatchBlobIsAcceptedOnlyWhenTheCoreAcceptsIt();
  testTheHostsPresetBrowserListsTheFactoryPatchesAndNothingElse();
  testLoadingAFactoryPresetSetsPatchAAndItsMacrosAndLeavesTheRestOfTheProject();
  testAFactoryPresetSoundsLikeTheSameStateLoadedAsAProject();
  testAPresetTheHostAsksForThatThePluginDoesNotHaveIsRefusedAndChangesNothing();
  testLoadingAFactoryPresetWhileProcessingNeverAllocatesOnTheAudioThread();
  return finish();
}
