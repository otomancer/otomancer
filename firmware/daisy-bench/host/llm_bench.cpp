// llm_bench: the benchmark runner on the host, with std::chrono nanoseconds standing in for cycles. Native timings are NOT
// Daisy figures: the tool exists to rank factory Patches by native render cost (scripts/daisy-bench/prepare.ts) and to check
// the runner and the Patch/script conversion without a board. It is built with 8 voices, like the firmware.
//   llm_bench --patch-blob FILE --script FILE [--patch-id ID] [--block N] [--only RUN] [--sample-rate HZ]
// The script file is the resolved text written by prepare.ts: "measure <frame>", "until <frame>", "on <frame> <note> <vel>",
// "off <frame> <note>".
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <sstream>
#include <string>
#include <vector>

#include "bench_runner.h"

using namespace llmsynth::bench;

namespace {

uint32_t nanos(void*) {
  return static_cast<uint32_t>(std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count());
}
uint32_t millis(void*) {
  return static_cast<uint32_t>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count());
}
void emit(void*, const char* line) { std::puts(line); }

bool readFile(const std::string& path, std::string* out) {
  std::ifstream f(path, std::ios::binary);
  if (!f) return false;
  out->assign(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());
  return true;
}

bool parseScript(const std::string& text, std::vector<NoteEvent>* events, Script* script, std::string* error) {
  std::istringstream lines(text);
  std::string word;
  uint32_t measure = 0, until = 0;
  std::string line;
  int n = 0;
  while (std::getline(lines, line)) {
    ++n;
    if (const size_t hash = line.find('#'); hash != std::string::npos) line.erase(hash);
    std::istringstream t(line);
    if (!(t >> word)) continue;
    unsigned long a = 0, b = 0, c = 0;
    if (word == "measure" && (t >> a)) measure = static_cast<uint32_t>(a);
    else if (word == "until" && (t >> a)) until = static_cast<uint32_t>(a);
    else if (word == "on" && (t >> a >> b >> c)) events->push_back({static_cast<uint32_t>(a), NoteKind::On, static_cast<uint32_t>(b), static_cast<uint32_t>(c)});
    else if (word == "off" && (t >> a >> b)) events->push_back({static_cast<uint32_t>(a), NoteKind::Off, static_cast<uint32_t>(b), 0u});
    else {
      *error = "line " + std::to_string(n) + ": not a resolved script line";
      return false;
    }
  }
  *script = {events->data(), static_cast<int>(events->size()), measure, until};
  return true;
}

}  // namespace

int main(int argc, char** argv) {
  std::string blobPath, scriptPath, patchId = "unnamed", only;
  int block = 48;
  double sampleRate = 48000.0;
  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    const char* v = i + 1 < argc ? argv[i + 1] : nullptr;
    if (!v) {
      std::fprintf(stderr, "usage: llm_bench --patch-blob FILE --script FILE [--patch-id ID] [--block N] [--only RUN] [--sample-rate HZ]\n");
      return 2;
    }
    ++i;
    if (arg == "--patch-blob") blobPath = v;
    else if (arg == "--script") scriptPath = v;
    else if (arg == "--patch-id") patchId = v;
    else if (arg == "--only") only = v;
    else if (arg == "--block") block = std::atoi(v);
    else if (arg == "--sample-rate") sampleRate = std::atof(v);
    else {
      std::fprintf(stderr, "unknown option %s\n", arg.c_str());
      return 2;
    }
  }
  std::string blob, text, err;
  if (blobPath.empty() || scriptPath.empty() || !readFile(blobPath, &blob) || !readFile(scriptPath, &text)) {
    std::fprintf(stderr, "cannot read the Patch blob or the script\n");
    return 2;
  }
  std::vector<NoteEvent> events;
  Script script{};
  if (!parseScript(text, &events, &script, &err)) {
    std::fprintf(stderr, "%s: %s\n", scriptPath.c_str(), err.c_str());
    return 2;
  }
  static llmsynth::Effects fx;
  Job job;
  job.patchId = patchId.c_str();
  job.blob = blob.data();
  job.blobSize = static_cast<int>(blob.size());
  job.script = script;
  job.sampleRate = static_cast<float>(sampleRate);
  job.block = block;
  job.only = only.empty() ? nullptr : only.c_str();
  const Platform platform{nullptr, nanos, millis, emit, 1000000000u, "host"};
  return run(job, platform, &fx);
}
