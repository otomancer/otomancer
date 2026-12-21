// The Pattern through the C ABI: what it plays (the event trace), when, and how keys, Play/Stop and Latch drive it.
// Reference numbers: 120 BPM at 48 kHz is 24000 samples per beat, so a 1/16 step is 6000 samples; steps start on the
// 32-sample control tick, so they land within 32 samples after the ideal time.
#include <cmath>
#include <cstring>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static constexpr int kStep16 = 6000;

struct Ev {
  int sample, note, vel, gate;
};

static void run(int samples) {
  static float l[128], r[128];
  for (int done = 0; done < samples; done += 128) llm_process(l, r, 128);
}

static std::vector<Ev> events() {
  std::vector<Ev> out;
  for (int i = 0; i < llm_trace_count(); ++i)
    out.push_back({static_cast<int>(llm_trace_sample(i)), llm_trace_note(i), llm_trace_velocity(i), llm_trace_gate(i)});
  return out;
}
static std::vector<Ev> ons() {
  std::vector<Ev> out;
  for (const Ev& e : events())
    if (e.gate == 1) out.push_back(e);
  return out;
}

struct Rig {
  PatchBlob blob;
  Rig() {
    setDefaults(blob);
    blob.pattern.mode = 1;  // arp
    blob.pattern.root = 48;
    blob.pattern.chordLength = 3;
    blob.pattern.chord[0] = 0;
    blob.pattern.chord[1] = 4;
    blob.pattern.chord[2] = 7;
    blob.pattern.division = 2;  // 1/16
    blob.pattern.steps[0].gate = 50.0f;
  }
  void steps(int n) { blob.pattern.stepCount = n; for (int i = 1; i < n; ++i) blob.pattern.steps[i] = blob.pattern.steps[0]; }
  void load() {
    llm_init(kSr);
    llm_trace_enable(1);
    llm_seed(7);
    std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
    CHECK(llm_load_patch(0) == 0);
  }
};

static bool near(int actual, int ideal) { return actual >= ideal && actual < ideal + 32; }

static void testLoadingNeverStartsAPattern() {
  Rig r;
  r.load();
  run(48000);
  CHECK(llm_trace_count() == 0);
  CHECK(llm_pattern_running() == 0);
}

static void testArpUpWalksTheStoredChordOnTheGrid() {
  Rig r;
  r.load();
  llm_transport(1);
  run(6 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 6);
  const int expect[6] = {48, 52, 55, 48, 52, 55};
  for (size_t i = 0; i < 6 && i < e.size(); ++i) {
    CHECK(e[i].note == expect[i]);
    CHECK(near(e[i].sample, static_cast<int>(i) * kStep16));
    CHECK(e[i].vel == 127);
  }
  // gate 50 %: the note ends half a step later
  const std::vector<Ev> all = events();
  CHECK(all.size() >= 2 && all[1].gate == 0 && all[1].note == 48 && near(all[1].sample, kStep16 / 2));
  CHECK(llm_pattern_running() == 1 && llm_transport_playing() == 1);
}

static void testOffModeIgnoresPlayAndKeysPlayNormally() {
  Rig r;
  r.blob.pattern.mode = 0;
  r.load();
  llm_transport(1);
  llm_note_on(60, 100);
  run(12000);
  CHECK(llm_trace_count() == 0);
  CHECK(llm_transport_playing() == 0);
  CHECK(llm_active_voices() == 1);
}

static void testStopReleasesAndNeverCuts() {
  Rig r;
  r.blob.engine.ampEnv_release = 400.0f;
  r.load();
  llm_transport(1);
  run(1000);
  llm_transport(0);
  run(128);
  CHECK(llm_active_voices() >= 1);  // still sounding in its release
  const std::vector<Ev> e = events();
  CHECK(e.back().gate == 0);
  CHECK(llm_pattern_running() == 0);
  const size_t n = e.size();
  run(4 * kStep16);
  CHECK(events().size() == n);
}

static void testKeysStartAtStepOneAndStopOnLastRelease() {
  Rig r;
  r.load();
  llm_note_on(60, 127);
  llm_note_on(64, 127);
  run(2 * kStep16);
  std::vector<Ev> e = ons();
  CHECK(e.size() >= 2);
  CHECK(e[0].note == 60 && e[1].note == 64);  // the keys, from step 1; the stored chord is not played
  llm_note_off(60);
  run(kStep16);
  CHECK(llm_pattern_running() == 1);  // a key is still down
  llm_note_off(64);
  run(128);
  CHECK(llm_pattern_running() == 0);
  const size_t n = events().size();
  run(3 * kStep16);
  CHECK(events().size() == n);
}

static void testKeysReplaceTheChordWhilePlayThenItReturns() {
  Rig r;
  r.load();
  llm_transport(1);
  run(kStep16 + 100);  // steps 1 and 2 played on the chord
  llm_note_on(70, 127);
  run(2 * kStep16);
  llm_note_off(70);
  run(2 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 6);
  CHECK(e[0].note == 48 && e[1].note == 52);
  CHECK(e[2].note == 70 && e[3].note == 70);
  CHECK(e[4].note == 48 || e[4].note == 52 || e[4].note == 55);  // back on the stored chord
  CHECK(llm_pattern_running() == 1);
}

static void testSequencePlaysEveryNoteOfTheSetShiftedByTheOffset() {
  Rig r;
  r.blob.pattern.mode = 2;
  r.steps(2);
  r.blob.pattern.steps[1].offset = 12;
  r.load();
  llm_transport(1);
  run(kStep16 + 100);
  const std::vector<Ev> e = ons();
  CHECK(e.size() == 6);
  const int expect[6] = {48, 52, 55, 60, 64, 67};
  for (size_t i = 0; i < e.size() && i < 6; ++i) CHECK(e[i].note == expect[i]);
  CHECK(e.size() >= 3 && e[0].sample == e[2].sample && e[3].sample == e[5].sample && e[3].sample > e[0].sample);
}

static void testStepVelocityScalesAndZeroIsARest() {
  Rig r;
  r.blob.pattern.mode = 2;
  r.blob.pattern.chordLength = 1;
  r.steps(3);
  r.blob.pattern.steps[0].velocity = 50.0f;
  r.blob.pattern.steps[1].velocity = 0.0f;
  r.blob.pattern.steps[2].velocity = 100.0f;
  r.load();
  llm_transport(1);
  run(2 * kStep16 + 100);
  const std::vector<Ev> e = ons();
  CHECK(e.size() == 2);
  CHECK(e.size() == 2 && e[0].vel == 64 && e[1].vel == 127 && near(e[1].sample, 2 * kStep16));
}

static void testArpOrders() {
  struct Case { int order; int octaves; int expect[8]; int count; };
  const Case cases[] = {
      {0, 1, {48, 52, 55, 48, 52, 55, 48, 52}, 8},
      {1, 1, {55, 52, 48, 55, 52, 48, 55, 52}, 8},
      {2, 1, {48, 52, 55, 52, 48, 52, 55, 52}, 8},
      {0, 2, {48, 52, 55, 60, 64, 67, 48, 52}, 8},
      {2, 2, {48, 52, 55, 60, 64, 67, 64, 60}, 8},
  };
  for (const Case& c : cases) {
    Rig r;
    r.blob.pattern.order = c.order;
    r.blob.pattern.octaves = c.octaves;
    r.blob.pattern.chord[0] = 0;
    r.load();
    llm_transport(1);
    run(8 * kStep16);
    const std::vector<Ev> e = ons();
    CHECK(static_cast<int>(e.size()) >= c.count);
    for (int i = 0; i < c.count && i < static_cast<int>(e.size()); ++i) CHECK(e[i].note == c.expect[i]);
  }
}

static void testAsPlayedFollowsKeyOrder() {
  Rig r;
  r.blob.pattern.order = 3;
  r.load();
  llm_note_on(67, 100);
  llm_note_on(60, 100);
  llm_note_on(64, 100);
  run(3 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 3 && e[0].note == 67 && e[1].note == 60 && e[2].note == 64);
}

static std::vector<int> randomRun(unsigned seed) {
  Rig r;
  r.blob.pattern.order = 4;
  r.load();
  llm_seed(seed);
  llm_transport(1);
  run(12 * kStep16);
  std::vector<int> notes;
  for (const Ev& e : ons()) notes.push_back(e.note);
  return notes;
}

static void testRandomOrderIsSeededAndStaysInTheSet() {
  const std::vector<int> a = randomRun(5), b = randomRun(5), c = randomRun(6);
  CHECK(a == b);
  CHECK(a != c);
  for (int n : a) CHECK(n == 48 || n == 52 || n == 55);
  bool varied = false;
  for (int n : a) varied |= n != a[0];
  CHECK(varied);
}

static void testProbability() {
  Rig r;
  r.blob.pattern.mode = 2;
  r.blob.pattern.chordLength = 1;
  r.steps(16);
  for (int i = 0; i < 16; ++i) r.blob.pattern.steps[i].probability = 0.0f;
  r.load();
  llm_transport(1);
  run(16 * kStep16);
  CHECK(llm_trace_count() == 0);

  Rig h;
  h.blob.pattern.mode = 2;
  h.blob.pattern.chordLength = 1;
  h.steps(16);
  for (int i = 0; i < 16; ++i) h.blob.pattern.steps[i].probability = 50.0f;
  h.load();
  llm_transport(1);
  run(64 * kStep16);
  const size_t played = ons().size();
  CHECK(played > 16 && played < 48);  // about half of 64
}

static void testSwingDelaysEverySecondStep() {
  Rig r;
  r.blob.pattern.swing = 100.0f;
  r.load();
  llm_transport(1);
  run(3 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 3);
  CHECK(near(e[1].sample, kStep16 + kStep16 / 3));  // triplet feel: a third of a step late
  CHECK(near(e[2].sample, 2 * kStep16));            // the grid is kept
}

static void testGateAboveHundredTiesIntoTheNextStep() {
  Rig r;
  r.blob.pattern.chordLength = 2;  // arp 48, 52
  r.blob.pattern.steps[0].gate = 150.0f;
  r.load();
  llm_transport(1);
  run(2 * kStep16 + 100);
  const std::vector<Ev> e = events();
  // on 48 at 0, on 52 at 6000 while 48 still sounds, off 48 at 9000
  CHECK(e.size() >= 3);
  CHECK(e[0].gate == 1 && e[1].gate == 1 && e[2].gate == 0 && e[2].note == 48);
  CHECK(e.size() >= 3 && near(e[2].sample, kStep16 * 3 / 2));
}

static void testTieOnTheSamePitchHasNoNewAttack() {
  Rig r;
  r.blob.pattern.mode = 2;
  r.blob.pattern.chordLength = 1;
  r.blob.pattern.steps[0].gate = 150.0f;
  r.load();
  llm_transport(1);
  run(3 * kStep16 + 100);
  CHECK(events().size() == 1);
  CHECK(llm_active_voices() == 1);
}

static void testLegatoTieGlidesWithoutRetrigger() {
  Rig r;
  r.blob.engine.voice_mode = 2;  // legato
  r.blob.engine.voice_glide = 100.0f;
  r.blob.pattern.chordLength = 2;
  r.blob.pattern.steps[0].gate = 150.0f;
  r.load();
  llm_transport(1);
  run(kStep16 + kStep16 / 2 - 400);
  CHECK(llm_active_voices() == 1);  // one mono voice carries the tied notes

  Rig p;  // the same in poly: two voices overlap
  p.blob.pattern.chordLength = 2;
  p.blob.pattern.steps[0].gate = 150.0f;
  p.load();
  llm_transport(1);
  run(kStep16 + kStep16 / 2 - 400);
  CHECK(llm_active_voices() == 2);
}

static void testTempoOverrideAndExternalClock() {
  Rig r;
  r.load();
  llm_set_tempo_override(240.0f);
  llm_transport(1);
  run(3 * kStep16);
  std::vector<Ev> e = ons();
  CHECK(e.size() >= 5 && near(e[4].sample, 4 * kStep16 / 2));  // twice as fast: steps every 3000 samples

  Rig x;
  x.load();
  llm_set_tempo_override(240.0f);
  llm_set_clock(60.0f, 0.0, 0);  // the host's clock wins over the override
  llm_transport(1);
  run(2 * kStep16);
  e = ons();
  CHECK(e.size() >= 2 && near(e[1].sample, 2 * kStep16));

  Rig y;
  y.load();
  llm_set_tempo_override(240.0f);
  llm_set_tempo_override(0.0f);  // cleared: the Patch's 120 again
  llm_transport(1);
  run(kStep16 + 100);
  e = ons();
  CHECK(e.size() >= 2 && near(e[1].sample, kStep16));
}

static void testTempoChangeTakesEffectFromTheNextStep() {
  Rig r;
  r.load();
  llm_transport(1);
  run(1000);  // inside step 1
  llm_set_tempo_override(240.0f);
  run(2 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 3);
  CHECK(near(e[1].sample, kStep16));             // step 1 still ran its 6000 samples
  CHECK(near(e[2].sample, kStep16 + kStep16 / 2));  // step 2 is at the new speed
}

static void testExternalClockAlignsAStartToTheGrid() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.1, 0);  // 0.1 beats into a beat; a 1/16 grid point is at 0.25
  llm_transport(1);
  run(kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 1 && near(e[0].sample, 3600));  // 0.15 beats = 3600 samples
}

// A Plugin host's transport only gives the Pattern its timing: it never starts or stops it.
static void testHostTransportDoesNotStartAPattern() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.0, 1);
  run(4 * kStep16);
  CHECK(llm_pattern_running() == 0);
  CHECK(llm_trace_count() == 0);
  CHECK(llm_active_voices() == 0);
  llm_set_clock(120.0f, 4.0, 0);
  CHECK(llm_pattern_running() == 0);
}

static void testHeldNotesRunThePatternOnTheHostsTempoAndGrid() {
  Rig r;  // the Patch's tempo is 120: the steps below can only come from the host's 60
  r.load();
  llm_set_clock(60.0f, 0.1, 0);  // transport stopped; a 1/16 grid point is at 0.25 beats: 0.15 beats = 7200 samples away
  llm_note_on(60, 127);
  run(7200 + 2 * 2 * kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 3);
  CHECK(e.size() >= 1 && near(e[0].sample, 7200));
  CHECK(e.size() >= 2 && near(e[1].sample, 7200 + 2 * kStep16));
  CHECK(e.size() >= 3 && near(e[2].sample, 7200 + 4 * kStep16));
}

static void testHeldNotesStartExactlyOnTheGridWhenTheBeatIsOnIt() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.25, 1);
  llm_note_on(60, 127);
  run(kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 1 && near(e[0].sample, 0));
}

static void testHostTransportWithHeldNotesNeverStopsThePattern() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.0, 1);
  llm_note_on(60, 127);
  run(2 * kStep16);
  llm_set_clock(120.0f, 2.0, 0);  // the host stops: held notes keep playing the Pattern
  run(2 * kStep16);
  CHECK(llm_pattern_running() == 1);
  CHECK(ons().size() >= 4);
}

static void testHostStopDoesNotStopAPatternStartedByPlay() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.0, 1);
  llm_transport(1);
  run(kStep16);
  llm_set_clock(120.0f, 1.0, 0);
  run(kStep16);
  CHECK(llm_pattern_running() == 1 && llm_transport_playing() == 1);
}

static void testHostTransportDoesNotStartADrone() {
  Rig r;
  r.blob.pattern.mode = 3;
  r.load();
  llm_set_clock(120.0f, 0.0, 1);
  run(kStep16);
  CHECK(llm_pattern_running() == 0 && llm_active_voices() == 0);
  llm_transport(1);  // only Play in Perform mode starts the drone
  run(1000);
  CHECK(llm_pattern_running() == 1 && llm_active_voices() == 3);
}

static void testPlayFromThePerformModeStartsTheChordWithAHostTransport() {
  Rig r;
  r.load();
  llm_set_clock(120.0f, 0.0, 1);
  llm_transport(1);
  run(kStep16);
  CHECK(llm_pattern_running() == 1 && llm_transport_playing() == 1);
  CHECK(ons().size() >= 1);
}

static void testLatchHoldsTheNoteSetUntilAFreshSet() {
  Rig r;
  r.load();
  llm_set_latch(1);
  llm_note_on(60, 127);
  llm_note_off(60);
  run(2 * kStep16);
  CHECK(llm_pattern_running() == 1);
  CHECK(ons().back().note == 60);
  llm_note_on(65, 127);  // all keys were up: a fresh set that replaces 60
  run(2 * kStep16);
  CHECK(ons().back().note == 65);
  llm_note_off(65);
  llm_set_latch(0);
  run(128);
  CHECK(llm_pattern_running() == 0);
}

static void testLatchHoldsPlayedNotesWithoutAPattern() {
  Rig r;
  r.blob.pattern.mode = 0;
  r.blob.engine.ampEnv_release = 50.0f;
  r.load();
  llm_set_latch(1);
  llm_note_on(60, 100);
  llm_note_off(60);
  run(24000);
  CHECK(llm_active_voices() == 1);
  llm_set_latch(0);
  run(24000);
  CHECK(llm_active_voices() == 0);
}

static void testDroneHoldsTheChordUntilStopAndKeysPlayOnTop() {
  Rig r;
  r.blob.pattern.mode = 3;
  r.load();
  llm_transport(1);
  run(4 * kStep16);
  std::vector<Ev> e = events();
  CHECK(e.size() == 3);
  for (const Ev& v : e) CHECK(v.gate == 1 && v.sample < 64);
  CHECK(llm_active_voices() == 3);
  llm_note_on(72, 100);
  llm_note_off(72);
  run(128);
  CHECK(events().size() == 3);  // keys are not Pattern events
  llm_transport(0);
  run(128);
  e = events();
  CHECK(e.size() == 6);
  for (size_t i = 3; i < e.size(); ++i) CHECK(e[i].gate == 0);
}

static void testLoadingWhileRunningKeepsTheClockAndALoadNeverStarts() {
  Rig r;
  r.load();
  llm_transport(1);
  run(kStep16 + 100);
  std::memcpy(llm_patch_buffer(0), &r.blob, sizeof(r.blob));
  CHECK(llm_load_patch(0) == 0);
  run(kStep16);
  const std::vector<Ev> e = ons();
  CHECK(e.size() >= 3 && near(e[2].sample, 2 * kStep16));  // not restarted by the reload
  // a Patch with the mode off stops it
  r.blob.pattern.mode = 0;
  std::memcpy(llm_patch_buffer(0), &r.blob, sizeof(r.blob));
  CHECK(llm_load_patch(0) == 0);
  run(128);
  CHECK(llm_pattern_running() == 0 && llm_transport_playing() == 0);
}

static void testAllNotesOffLeavesThePatternAndLatchAlone() {
  Rig r;
  r.load();
  llm_transport(1);
  run(1000);
  llm_all_notes_off();
  CHECK(llm_transport_playing() == 1);
  run(2 * kStep16);
  CHECK(ons().size() >= 2);
}

static void testAllNotesOffOnADroneKeepsTheDroneRunning() {
  Rig r;
  r.blob.pattern.mode = 3;
  r.load();
  llm_transport(1);
  run(1000);
  llm_all_notes_off();
  run(256);
  CHECK(llm_transport_playing() == 1 && llm_pattern_running() == 1);
  CHECK(ons().size() == 6);  // the Pattern is left as it is, so the drone starts again
}

int main() {
  testLoadingNeverStartsAPattern();
  testArpUpWalksTheStoredChordOnTheGrid();
  testOffModeIgnoresPlayAndKeysPlayNormally();
  testStopReleasesAndNeverCuts();
  testKeysStartAtStepOneAndStopOnLastRelease();
  testKeysReplaceTheChordWhilePlayThenItReturns();
  testSequencePlaysEveryNoteOfTheSetShiftedByTheOffset();
  testStepVelocityScalesAndZeroIsARest();
  testArpOrders();
  testAsPlayedFollowsKeyOrder();
  testRandomOrderIsSeededAndStaysInTheSet();
  testProbability();
  testSwingDelaysEverySecondStep();
  testGateAboveHundredTiesIntoTheNextStep();
  testTieOnTheSamePitchHasNoNewAttack();
  testLegatoTieGlidesWithoutRetrigger();
  testTempoOverrideAndExternalClock();
  testTempoChangeTakesEffectFromTheNextStep();
  testExternalClockAlignsAStartToTheGrid();
  testHostTransportDoesNotStartAPattern();
  testHeldNotesRunThePatternOnTheHostsTempoAndGrid();
  testHeldNotesStartExactlyOnTheGridWhenTheBeatIsOnIt();
  testHostTransportWithHeldNotesNeverStopsThePattern();
  testHostStopDoesNotStopAPatternStartedByPlay();
  testHostTransportDoesNotStartADrone();
  testPlayFromThePerformModeStartsTheChordWithAHostTransport();
  testLatchHoldsTheNoteSetUntilAFreshSet();
  testLatchHoldsPlayedNotesWithoutAPattern();
  testDroneHoldsTheChordUntilStopAndKeysPlayOnTop();
  testLoadingWhileRunningKeepsTheClockAndALoadNeverStarts();
  testAllNotesOffLeavesThePatternAndLatchAlone();
  testAllNotesOffOnADroneKeepsTheDroneRunning();
  return finish();
}
