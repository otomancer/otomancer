// The Plugin through its CLAP entry points: identity, notes and MIDI from the host, any block size and sample rate, no
// allocation while it processes, the Plugin host's clock, and independent instances.
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <new>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"
#include "test_host.h"

namespace schema = llmsynth::schema;
using testhost::Audio;
using testhost::Event;
using testhost::Host;

// ---- allocation counter: every global operator new variant ------------------------------------------------------------
static long g_allocations = 0;
void* operator new(std::size_t n) {
  ++g_allocations;
  if (void* p = std::malloc(n ? n : 1)) return p;
  std::abort();
}
void* operator new[](std::size_t n) { return operator new(n); }
void* operator new(std::size_t n, std::align_val_t) { return operator new(n); }
void* operator new[](std::size_t n, std::align_val_t) { return operator new(n); }
void* operator new(std::size_t n, const std::nothrow_t&) noexcept { ++g_allocations; return std::malloc(n ? n : 1); }
void* operator new[](std::size_t n, const std::nothrow_t&) noexcept { ++g_allocations; return std::malloc(n ? n : 1); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }
void operator delete(void* p, std::align_val_t) noexcept { std::free(p); }
void operator delete[](void* p, std::align_val_t) noexcept { std::free(p); }

namespace {

Event on(uint64_t frame, int note, int velocity = 100) { return {frame, Event::NoteOn, note, velocity, 0}; }
Event off(uint64_t frame, int note) { return {frame, Event::NoteOff, note, 0, 0}; }
Event midi(uint64_t frame, int status, int d1, int d2) { return {frame, Event::Midi, status, d1, d2}; }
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

int main() {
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
  return finish();
}
