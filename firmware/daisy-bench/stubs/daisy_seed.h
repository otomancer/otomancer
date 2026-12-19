// A HOST STUB of the few libDaisy / CMSIS names src/main.cpp uses, so the firmware translation unit can be
// syntax-checked without the ARM toolchain or libDaisy (the CMake target daisy_bench_main_check). It is written from
// memory of the libDaisy API and proves only that main.cpp is self-consistent C++20 against these names. The real headers
// are the authority: the first build with libDaisy (README) may need small corrections. Never used by the firmware build.
#pragma once
#include <cstdint>

struct DWT_Type {
  volatile uint32_t CTRL, CYCCNT, LAR;
};
struct CoreDebug_Type {
  volatile uint32_t DEMCR;
};
inline DWT_Type g_stubDwt;
inline CoreDebug_Type g_stubCoreDebug;
#define DWT (&g_stubDwt)
#define CoreDebug (&g_stubCoreDebug)
#define CoreDebug_DEMCR_TRCENA_Msk (1u << 24)
#define DWT_CTRL_CYCCNTENA_Msk (1u << 0)

#define DSY_SDRAM_BSS __attribute__((section(".sdram_bss")))

namespace daisy {
class DaisySeed {
 public:
  void Configure() {}
  void Init(bool boost = false) { (void)boost; }
  static void StartLog(bool wait_for_pc = false) { (void)wait_for_pc; }
  static void PrintLine(const char* format, ...) __attribute__((format(printf, 1, 2)));
};
inline void DaisySeed::PrintLine(const char*, ...) {}
class System {
 public:
  static uint32_t GetSysClkFreq() { return 480000000u; }
  static uint32_t GetNow() { return 0; }
  static void Delay(uint32_t ms) { (void)ms; }
};
}  // namespace daisy
