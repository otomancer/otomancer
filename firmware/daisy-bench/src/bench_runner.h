// The benchmark runner: platform-independent, so the same code runs on the Daisy Seed3 (firmware/daisy-bench/src/main.cpp)
// and on the host (llm_bench and the runner test). It drives the UNCHANGED core through its C ABI with a fixed note
// script, times each llm_process block with a cycle counter the platform provides, and reports plain text lines.
//
// No heap, no exceptions, no floating-point printf (newlib-nano on the Daisy has none): the report carries integers only.
// Report lines (the contract of scripts/daisy-bench/report.ts), each at most 120 characters (libDaisy's log line limit is 128):
//   LLMBENCH 1 fw=<name> patch=<id> inputs=0x<hash>
//   CONFIG sr=<Hz> block=<frames> voices=<max> reverb_lines=<8|4> cpu_hz=<Hz> overhead=<cycles>
//   SCRIPT notes=<n> measure_from=<frame> until=<frame>
//   WAVETABLE init_ms=<ms> init_cycles=<cycles, 32-bit, wraps after 2^32>     (the first llm_init of the process)
//   RUN name=<run> notes=<n> blocks=<n> cps100=<cycles per sample x 100> max_block=<c> min_block=<c> peak=<voices> sum=0x<hash>
//   ERROR <text>
//   DONE
// Runs: voices-0, 1, 2, 4, 8 (the first n Note-ons of the script) through llm_process, and fx-only (the Effects chain alone,
// on a fixed noise stimulus, with the Patch's fx parameters). cps100 averages the measuring window only (frames = blocks x block).
#pragma once
#include <cstdint>

#include "effects.h"

namespace llmsynth::bench {

inline constexpr int kMaxBlock = 256;
// libDaisy's USB log buffer holds 128 bytes; a report line is at most kMaxReportLine characters, and a longer one is an ERROR.
inline constexpr int kLogBuffer = 128;
inline constexpr int kMaxReportLine = 120;

enum class NoteKind : uint32_t { Off = 0, On = 1 };

// A note event of the script. All fields are 32-bit so that the input hash is the same on every target.
struct NoteEvent {
  uint32_t frame;
  NoteKind kind;
  uint32_t note;
  uint32_t velocity;
};

// Events are applied at the first block boundary at or after their frame. Blocks from `measureFrom` up to `untilFrame` are measured.
struct Script {
  const NoteEvent* events;
  int count;
  uint32_t measureFrom;
  uint32_t untilFrame;
};

struct Platform {
  void* ctx;
  uint32_t (*cycles)(void* ctx);  // a free-running 32-bit cycle counter (DWT->CYCCNT on the Daisy)
  uint32_t (*millis)(void* ctx);  // wall-clock milliseconds, to time llm_init without the 32-bit cycle wrap
  void (*emit)(void* ctx, const char* line);
  uint32_t cpuHz;
  const char* firmware;
};

struct Job {
  const char* patchId;
  const void* blob;  // the Patch in the core's flat layout (llm_patch_size() bytes)
  int blobSize;
  Script script;
  float sampleRate;
  int block;           // frames per llm_process call, 1..kMaxBlock (libDaisy's default is 48)
  const char* only;    // run only the run with this name (null: all of them)
};

// `fxScratch` is a second, caller-owned Effects instance (it is large: place it in SDRAM on the Daisy).
// Returns 0, or non-zero after an ERROR line. The first call of the process measures the wavetable generation.
int run(const Job& job, const Platform& platform, Effects* fxScratch);

// The fx parameters of a Patch blob, as the Effects chain takes them. This mirrors Engine::fxParams() (core/src/engine.cpp),
// which is private; bench_runner_test compares the two through llm_effective_param, so a drift fails a test. Needs a blob
// of llm_patch_size() bytes.
FxParams fxParamsFromBlob(const void* blob);

// The FNV-1a hash of the inputs (Patch blob, events, window, sample rate, block): the same inputs give the same hash on
// every target, so a report can be matched to the Patch and note script it came from.
uint32_t inputsHash(const Job& job);

}  // namespace llmsynth::bench
