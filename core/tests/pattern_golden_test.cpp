// Golden traces of the Pattern (docs/testing.md, Pattern): the event trace, not the audio, of each mode, every arp
// order including random, sequence with probability, drone, a tempo override and Latch. A golden file holds one event
// per line: "sample note velocity gate". Run with LLM_UPDATE_GOLDEN=1 to rewrite them after a deliberate change.
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static constexpr float kSr = 48000.0f;
static const char* g_dir = ".";

static void run(int samples) {
  static float l[128], r[128];
  for (int done = 0; done < samples; done += 128) llm_process(l, r, 128);
}

static std::string traceText() {
  std::string out;
  char line[64];
  for (int i = 0; i < llm_trace_count(); ++i) {
    std::snprintf(line, sizeof line, "%u %d %d %d\n", llm_trace_sample(i), llm_trace_note(i), llm_trace_velocity(i), llm_trace_gate(i));
    out += line;
  }
  return out;
}

static void compare(const char* name) {
  const std::string actual = traceText();
  const std::string path = std::string(g_dir) + "/" + name + ".txt";
  if (std::getenv("LLM_UPDATE_GOLDEN")) {
    std::FILE* f = std::fopen(path.c_str(), "wb");
    CHECK(f != nullptr);
    if (f) {
      std::fwrite(actual.data(), 1, actual.size(), f);
      std::fclose(f);
    }
    return;
  }
  std::FILE* f = std::fopen(path.c_str(), "rb");
  if (!f) {
    std::fprintf(stderr, "missing golden file %s (run with LLM_UPDATE_GOLDEN=1)\n", path.c_str());
    ++g_failures;
    return;
  }
  std::string expected;
  char buf[4096];
  size_t n;
  while ((n = std::fread(buf, 1, sizeof buf, f)) > 0) expected.append(buf, n);
  std::fclose(f);
  if (expected != actual) {
    std::fprintf(stderr, "%s: the trace differs from the golden file\n", name);
    ++g_failures;
  }
  CHECK(!actual.empty());
}

// An arp on a 4-note chord, 1/16 at 120 BPM, one default step; `edit` adjusts the Patch.
static PatchBlob base() {
  PatchBlob b;
  setDefaults(b);
  b.pattern.mode = 1;
  b.pattern.root = 48;
  b.pattern.chordLength = 4;
  b.pattern.chord[0] = 0;
  b.pattern.chord[1] = 3;
  b.pattern.chord[2] = 7;
  b.pattern.chord[3] = 10;
  b.pattern.division = 2;
  return b;
}

static void start(const PatchBlob& b, float sr = kSr) {
  llm_init(sr);
  llm_trace_enable(1);
  llm_seed(12345);
  std::memcpy(llm_patch_buffer(0), &b, sizeof b);
  CHECK(llm_load_patch(0) == 0);
}

static void arpOrder(const char* name, int order, int octaves) {
  PatchBlob b = base();
  b.pattern.order = order;
  b.pattern.octaves = octaves;
  start(b);
  llm_transport(1);
  run(static_cast<int>(kSr));
  compare(name);
}

// The same Pattern at 192 kHz plays the same notes at the same musical times: each event lands at four times its
// 48 kHz sample, give or take the control interval (events are placed on control-rate ticks).
static void arpKeepsTimeAtTheHighestRate() {
  struct Event {
    unsigned sample;
    int note;
  };
  auto play = [](float sr, std::vector<Event>& out) {
    start(base(), sr);
    llm_transport(1);
    run(static_cast<int>(sr));
    for (int i = 0; i < llm_trace_count(); ++i) out.push_back({llm_trace_sample(i), llm_trace_note(i)});
  };
  std::vector<Event> slow, fast;
  play(kSr, slow);
  play(4.0f * kSr, fast);
  CHECK(slow.size() > 8 && slow.size() == fast.size());
  for (size_t i = 0; i < slow.size() && i < fast.size(); ++i) {
    CHECK(slow[i].note == fast[i].note);
    const long diff = static_cast<long>(fast[i].sample) - 4L * static_cast<long>(slow[i].sample);
    CHECK(diff >= -4 * 32 && diff <= 4 * 32);
  }
}

int main(int argc, char** argv) {
  if (argc > 1) g_dir = argv[1];

  arpOrder("arp-up", 0, 2);
  arpOrder("arp-down", 1, 2);
  arpOrder("arp-up-down", 2, 2);
  arpOrder("arp-random", 4, 2);
  arpKeepsTimeAtTheHighestRate();

  {  // as played: the keys, in the order pressed
    PatchBlob b = base();
    b.pattern.order = 3;
    start(b);
    llm_note_on(67, 100);
    llm_note_on(60, 80);
    llm_note_on(64, 120);
    run(static_cast<int>(kSr) / 2);
    llm_note_off(60);
    llm_note_off(64);
    llm_note_off(67);
    run(4800);
    compare("arp-as-played");
  }
  {  // a sequence of 4 steps with offsets, rests, gates and probability, on a chord
    PatchBlob b = base();
    b.pattern.mode = 2;
    b.pattern.chordLength = 2;
    b.pattern.division = 5;  // 1/8
    b.pattern.swing = 40.0f;
    b.pattern.stepCount = 4;
    const int offsets[4] = {0, 12, -5, 7};
    const float velocities[4] = {100.0f, 60.0f, 0.0f, 85.0f};
    const float gates[4] = {50.0f, 80.0f, 50.0f, 150.0f};
    const float probabilities[4] = {100.0f, 70.0f, 100.0f, 50.0f};
    for (int i = 0; i < 4; ++i) {
      b.pattern.steps[i] = {offsets[i], velocities[i], gates[i], probabilities[i]};
    }
    start(b);
    llm_transport(1);
    run(static_cast<int>(kSr) * 3);
    compare("sequence-probability");
  }
  {
    PatchBlob b = base();
    b.pattern.mode = 3;
    start(b);
    llm_transport(1);
    run(static_cast<int>(kSr) / 2);
    llm_transport(0);
    run(4800);
    compare("drone");
  }
  {  // the user's tempo override, and a change in the middle of a step
    PatchBlob b = base();
    start(b);
    llm_set_tempo_override(90.0f);
    llm_transport(1);
    run(static_cast<int>(kSr) / 2);
    llm_set_tempo_override(180.0f);
    run(static_cast<int>(kSr) / 2);
    compare("tempo-override");
  }
  {  // Latch: the keys are released and the arp goes on; a new key replaces the set; Latch off ends it
    PatchBlob b = base();
    start(b);
    llm_set_latch(1);
    llm_note_on(60, 100);
    llm_note_on(67, 100);
    run(4800);
    llm_note_off(60);
    llm_note_off(67);
    run(static_cast<int>(kSr) / 4);
    llm_note_on(72, 100);
    llm_note_off(72);
    run(static_cast<int>(kSr) / 4);
    llm_set_latch(0);
    run(4800);
    compare("latch");
  }
  return finish();
}
