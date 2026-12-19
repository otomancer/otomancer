// Host test of the benchmark runner (src/bench_runner.h), through its public interface with a FAKE cycle counter.
// Nothing here is a measurement: the fake clock charges a made-up cost per sounding voice, so the test checks the
// runner's own behaviour (note script, measuring window, voice cap, report format, determinism), not any hardware figure.
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "bench_runner.h"
#include "check.h"
#include "llm_synth.h"
#include "patch_schema.h"

using namespace llmsynth::bench;

namespace {

constexpr uint32_t kPerVoiceCharge = 2000;  // fake cycles charged per sounding voice at each clock read
constexpr uint32_t kBaseCharge = 50;

struct FakeClock {
  uint32_t now = 0;
  uint32_t ms = 0;
  std::vector<std::string> lines;
};

uint32_t fakeCycles(void* ctx) {
  auto* c = static_cast<FakeClock*>(ctx);
  c->now += kBaseCharge + kPerVoiceCharge * static_cast<uint32_t>(llm_active_voices());
  return c->now;
}
uint32_t fakeMillis(void* ctx) { return static_cast<FakeClock*>(ctx)->ms += 5; }
void fakeEmit(void* ctx, const char* line) { static_cast<FakeClock*>(ctx)->lines.emplace_back(line); }

// 8 notes held from the start (a few frames apart), measured from 0.5 s to 1.5 s at 48 kHz, block 48.
std::vector<NoteEvent> chord() {
  std::vector<NoteEvent> e;
  for (uint32_t i = 0; i < 8; ++i) e.push_back({i * 480u, 1, 48 + 4 * i, 100});
  return e;
}

llmsynth::schema::PatchBlob initBlob() {
  // A minimal held sound; the staging buffer is empty until a host fills it, and the core clamps whatever it gets.
  llmsynth::schema::PatchBlob p;
  std::memset(&p, 0, sizeof p);
  p.schemaVersion = llmsynth::schema::kSchemaVersion;
  p.tempo = 120.0f;
  p.engine.oscA_level = 100.0f;
  p.engine.filter_cutoff = 8000.0f;
  p.engine.ampEnv_attack = 5.0f;
  p.engine.ampEnv_decay = 100.0f;
  p.engine.ampEnv_sustain = 100.0f;
  p.engine.ampEnv_release = 200.0f;
  p.engine.voice_level = -12.0f;
  return p;
}

std::vector<std::string> runAll(const char* only = nullptr, int block = 48) {
  static llmsynth::Effects fx;
  const llmsynth::schema::PatchBlob p = initBlob();
  const std::vector<NoteEvent> ev = chord();
  FakeClock clock;
  Job job;
  job.patchId = "test:fake";
  job.blob = &p;
  job.blobSize = static_cast<int>(sizeof p);
  job.script = {ev.data(), static_cast<int>(ev.size()), 24000, 72000};
  job.sampleRate = 48000.0f;
  job.block = block;
  job.only = only;
  Platform plat{&clock, fakeCycles, fakeMillis, fakeEmit, 480000000u, "host-fake"};
  CHECK(run(job, plat, &fx) == 0);
  return clock.lines;
}

std::string field(const std::string& line, const char* key) {
  const std::string k = std::string(key) + "=";
  const size_t at = line.find(" " + k);
  if (at == std::string::npos) return "";
  const size_t from = at + 1 + k.size();
  const size_t end = line.find(' ', from);
  return line.substr(from, end == std::string::npos ? std::string::npos : end - from);
}

const std::string* runLine(const std::vector<std::string>& lines, const char* name) {
  for (const std::string& l : lines)
    if (l.rfind("RUN ", 0) == 0 && field(l, "name") == name) return &l;
  return nullptr;
}

}  // namespace

int main() {
  const std::vector<std::string> a = runAll();

  // The report has the documented shape and every line fits the 128-byte libDaisy log buffer.
  CHECK(a.size() >= 9);
  CHECK(a.front().rfind("LLMBENCH 1 ", 0) == 0);
  CHECK(a.back() == "DONE");
  for (const std::string& l : a) CHECK(l.size() <= 120);
  CHECK(field(a[0], "patch") == "test:fake");
  bool sawWavetable = false;
  for (const std::string& l : a) sawWavetable |= l.rfind("WAVETABLE ", 0) == 0 && !field(l, "init_ms").empty() && !field(l, "init_cycles").empty();
  CHECK(sawWavetable);
  for (const char* n : {"voices-0", "voices-1", "voices-2", "voices-4", "voices-8", "fx-only"}) CHECK(runLine(a, n) != nullptr);

  // The measuring window is exact: blocks of 48 frames from frame 24000 up to 72000.
  const std::string* v8 = runLine(a, "voices-8");
  CHECK(v8 != nullptr);
  if (v8) {
    CHECK(field(*v8, "blocks") == "1000");
    // n held notes sound as n voices: the cap on notes is the runner's, the voice count the core's.
    CHECK(field(*v8, "peak") == "8");
    // The fake clock charges 8 voices * 2000 + 50 per read; the runner subtracts its calibrated read overhead (50 at
    // 0 voices), so every block costs 16000 fake cycles: 16000 / 48 = 333.33 per sample, x100 = 33333.
    CHECK(field(*v8, "max_block") == "16000");
    CHECK(field(*v8, "min_block") == "16000");
    CHECK(field(*v8, "cps100") == "33333");
  }
  for (const auto& [name, voices] : std::vector<std::pair<const char*, int>>{{"voices-0", 0}, {"voices-1", 1}, {"voices-2", 2}, {"voices-4", 4}}) {
    const std::string* l = runLine(a, name);
    CHECK(l != nullptr);
    if (l) CHECK(field(*l, "peak") == std::to_string(voices));
  }

  // The same Patch and script give the same report, checksum of the rendered audio included.
  const std::vector<std::string> b = runAll();
  CHECK(a == b);
  const std::string inputs = field(a[0], "inputs");
  CHECK(inputs.rfind("0x", 0) == 0);

  // `only` selects one run.
  const std::vector<std::string> only = runAll("voices-8");
  int runs = 0;
  for (const std::string& l : only) runs += l.rfind("RUN ", 0) == 0;
  CHECK(runs == 1);

  // A blob of the wrong size is an ERROR line and a non-zero result, not a crash.
  {
    static llmsynth::Effects fx;
    FakeClock clock;
    const std::vector<NoteEvent> ev = chord();
    char junk[10] = {};
    Job job;
    job.patchId = "junk";
    job.blob = junk;
    job.blobSize = sizeof junk;
    job.script = {ev.data(), static_cast<int>(ev.size()), 24000, 72000};
    job.sampleRate = 48000.0f;
    job.block = 48;
    Platform plat{&clock, fakeCycles, fakeMillis, fakeEmit, 480000000u, "host-fake"};
    CHECK(run(job, plat, &fx) != 0);
    bool sawError = false;
    for (const std::string& l : clock.lines) sawError |= l.rfind("ERROR ", 0) == 0;
    CHECK(sawError);
  }

  if (g_failures) return 1;
  std::puts("bench_runner_test: ok");
  return 0;
}
