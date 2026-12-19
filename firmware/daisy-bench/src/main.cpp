// Daisy Seed3 benchmark firmware: a TEST TOOL, not the hardware build. It builds the unchanged core (core/src) with
// libDaisy at polyphony 8, runs the fixed note script on the heaviest factory Patch (generated/patch_blob.h,
// generated/note_script.h, written by `pnpm bench:prepare`), counts cycles with DWT->CYCCNT per block, times the
// wavetable generation of the first llm_init, and reports over USB serial (see bench_runner.h for the format).
//
// The audio engine is not started: the core is driven from the main loop, so the audio interrupt cannot disturb the
// counts (USB interrupts still can; a max_block outlier is reported, not hidden).
//
// STATUS: not built against the real libDaisy yet (no ARM toolchain where this was written). See the README.
#include <cstdio>
#include <cstring>
#include <new>

#include "bench_runner.h"
#include "daisy_seed.h"
#include "note_script.h"  // generated: kNoteEvents, kNoteEventCount, kMeasureFrom, kUntilFrame, kSampleRate, kBlock
#include "patch_blob.h"   // generated: kPatchId, kPatchBlob, kPatchBlobSize

using namespace daisy;

// The core keeps ~19 MB of static storage (Engine with the delay and reverb lines, 16.7 MB of wavetables): it cannot
// live in the 512 KB of internal RAM. core_sdram.lds.in (generated per build) places the core objects' .bss in SDRAM (see the README). Two
// consequences handled here:
//  - SDRAM only works after the board is initialised, but the core's static constructors (Engine) run before main().
//    A higher-priority constructor initialises the board first, then clears the SDRAM section (not zeroed by startup).
//  - the DaisySeed object is therefore constructed by hand in that hook instead of as an ordinary global.
extern "C" char __llm_core_bss_start[];
extern "C" char __llm_core_bss_end[];

namespace {

alignas(DaisySeed) unsigned char g_seedStorage[sizeof(DaisySeed)];
DaisySeed& hw() { return *reinterpret_cast<DaisySeed*>(g_seedStorage); }

// A second Effects instance for the "fx-only" run, in SDRAM, constructed in main() once SDRAM is up.
alignas(64) unsigned char g_fxStorage[sizeof(llmsynth::Effects)] DSY_SDRAM_BSS;

constexpr int kMaxLines = 40;
char g_lines[kMaxLines][128];
int g_lineCount = 0;

uint32_t cycles(void*) { return DWT->CYCCNT; }
uint32_t millis(void*) { return System::GetNow(); }
void emit(void*, const char* line) {
  if (g_lineCount < kMaxLines) std::snprintf(g_lines[g_lineCount++], sizeof g_lines[0], "%s", line);
  hw().PrintLine("%s", line);
  System::Delay(5);  // let the USB log drain: it is a small buffer
}

}  // namespace

__attribute__((constructor(101))) static void earlyBoardInit() {
  new (g_seedStorage) DaisySeed();
  hw().Configure();
  hw().Init(true);  // true: boost to 480 MHz
  std::memset(__llm_core_bss_start, 0, static_cast<size_t>(__llm_core_bss_end - __llm_core_bss_start));
}

int main() {
  hw().StartLog(true);  // wait for a serial terminal: the first lines are not lost

  CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;  // enable the DWT unit
  DWT->LAR = 0xC5ACCE55u;                          // Cortex-M7: unlock the DWT registers
  DWT->CYCCNT = 0;
  DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;

  auto* fx = new (g_fxStorage) llmsynth::Effects();

  llmsynth::bench::Job job;
  job.patchId = kPatchId;
  job.blob = kPatchBlob;
  job.blobSize = kPatchBlobSize;
  job.script = {kNoteEvents, kNoteEventCount, kMeasureFrom, kUntilFrame};
  job.sampleRate = kSampleRate;
  job.block = kBlock;
  job.only = nullptr;
  const llmsynth::bench::Platform platform{nullptr, cycles, millis, emit, System::GetSysClkFreq(), "daisy"};

  llmsynth::bench::run(job, platform, fx);

  // Print the stored report again every 10 s, so a terminal opened late still sees it.
  for (;;) {
    System::Delay(10000);
    for (int i = 0; i < g_lineCount; ++i) {
      hw().PrintLine("%s", g_lines[i]);
      System::Delay(5);
    }
  }
}
