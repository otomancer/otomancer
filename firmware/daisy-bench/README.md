# Daisy Seed3 benchmark firmware

A **test tool**, not the hardware build ([testing, Daisy Seed3 acceptance figures](../../docs/testing.md#daisy-seed3-acceptance-figures)). It builds the unchanged core (`core/src`) with libDaisy at polyphony 8, plays a fixed note script on the heaviest factory Patch, counts cycles with `DWT->CYCCNT` per block, times the wavetable generation at boot, and reports over USB serial. `scripts/daisy-bench/check.ts` then checks the two acceptance figures.

## Status: nothing here has run on a board

| Part | State |
|---|---|
| Runner (`src/bench_runner.*`), host tool (`host/llm_bench.cpp`) | built and tested on the host (`pnpm test:core`): note script, windows, voice cap, report format, determinism. Tested with a **fake** cycle counter. |
| Patch JSON to blob header, note script header, Patch choice, report parser and acceptance check | built and tested (`pnpm test:scripts`). The acceptance tests run on **synthetic** captures with invented numbers. |
| `src/main.cpp` (the firmware) | **compiled on the host only against hand-written stubs** of libDaisy (`stubs/daisy_seed.h`, `pnpm test:core`, target `daisy_bench_main_check`). That proves it is self-consistent C++20 against the names it assumes, nothing more. |
| `Makefile`, `build.sh`, `core_sdram.lds.in` | **unbuilt**. Written from memory of libDaisy's conventions (partly checked against libDaisy's `core/Makefile` and `system.h` on GitHub: `LDFLAGS +=`, `-fno-exceptions -fno-rtti` present, `System::GetSysClkFreq()`, objects named by `notdir`); expect small corrections on first build. The guard scripts the build uses (`check-flags.sh`, `check-size.sh`, `gen-ldscript.sh`) are tested on synthetic inputs (`pnpm test:scripts`). |
| Cycle counts, per-module costs, wavetable time | **none exist**. No measurement was made or estimated. The ticket's hardware boxes stay unticked. |

## What it measures

- **Acceptance figure 1**: cycles per sample of the `voices-8` run (8 notes held, all 8 voices sounding, effects on) averaged over the measuring window. Limit: 70 % of `cpu_hz / sample_rate` (about 10,000 cycles per sample at 480 MHz and 48 kHz, so 7,000).
- **Acceptance figure 2**: wall-clock time of the first `llm_init` (wavetable generation, the dominant part, plus the default Patch). Limit: 3 s. Timed with the system millisecond tick, because the 32-bit cycle counter wraps after 8.9 s; the cycle count is printed as well.
- **Per-module cost (what this can and cannot give)**: the core stays unchanged and has no per-module hook, so costs come from runs through its C ABI and from the Effects chain's own interface:
  - `voices-0`, `1`, `2`, `4`, `8`: the first n notes of the script. `voices-0` is the control rate plus the effects chain **on silence**.
  - `fx-only`: the whole Effects chain (Drive, Chorus, Delay, Reverb, Tone, limiter) alone, on a fixed noise input, with the Patch's fx parameters (`fxParamsFromBlob`, which mirrors `Engine::fxParams()`; `bench_runner_test` compares it field by field with the core's `llm_effective_param`, so a drift fails the test).
  - The rows **overlap and do not sum**: `voices-0` already contains an effects cost (on silence, where denormal flushing and the Drive's `mix > 0` skip make it cheaper than on sound), `fx-only` measures the effects on noise, and "one voice" `(voices-8 - voices-1) / 7` and "8 voices" `voices-8 - voices-0` are differences that assume the effects cost does not depend on the input. Only `voices-8` is an acceptance figure; `bench:check` prints this caveat under the table.
  - **Why Drive, Chorus, Delay, Reverb and Tone are not split**: `Effects::process` has no per-stage bypass, and no Patch parameter turns a stage off (a mix of 0 only changes the blend; the stages still run, except that Drive is skipped at amount 0). A split therefore needs instrumentation: a cycle read around each stage inside `Effects::processChunk` (a core change, or a copy of `effects.cpp` in the firmware tree), or compile-time stage switches. Oscillators, filter, envelopes and modulation inside a voice are likewise not split. Do this only if the totals are over budget and the levers below need to know where the cycles are.
- Also reported: the worst block (`max_block`), the calibrated cost of reading the counter (`overhead`, subtracted), and a checksum of the rendered audio (`sum`). The checksum need not equal the host's (float rounding may differ); it only tells two board runs apart.
- The audio engine is not started: the core runs from the main loop, so audio interrupts do not disturb the counts. USB interrupts still can; look at `max_block` against `min_block`.

## The heaviest factory Patch

`pnpm bench:prepare` ranks the factory Patches by **native** render cost: the median over 5 runs of the `voices-8` run of `build/core/llm_bench` (the same runner, built at 8 voices, -O2), among the Patches that really reach 8 sounding voices (a mono, legato or very short Patch cannot be the 8-voice worst case). The highest wins and is written into `generated/`. The ranking is printed and saved in `generated/selection.json`.

**This is a ranking by native x86 cost, not by Daisy cost.** On the Cortex-M7 the order can differ (no SIMD, SDRAM-resident delay lines, `std::sin` and friends in software, different cache behaviour). The owner should therefore **run the bench on the top 2-3 candidates on the board and judge acceptance on the worst of them**. `pnpm bench:prepare` prints the top N candidates (`--candidates N`, default 3) with the command for each (`pnpm bench:prepare --patch factory:<slug>`, then build, flash and check again). It also says when two Patches are within 5 % natively. The ranking is redone whenever factory Patches are added; the Patch that ran is in the `LLMBENCH` line of every capture.

## Steps for the owner

1. **Buy** a Daisy Seed3 (Electro-Smith) and a USB-C data cable. No other hardware is needed (the audio codec is not used).
2. **Install** the Arm GNU toolchain (`arm-none-eabi-gcc`, 10 or newer for C++20; check the libDaisy README for its supported version) and `dfu-util`. Check out libDaisy with its submodules, and note the commit you use:
   `git clone --recursive https://github.com/electro-smith/libDaisy ~/libDaisy`
3. **Prepare** the inputs (needs the native build, which `pnpm test:core` makes):
   ```
   pnpm test:core
   pnpm bench:prepare              # writes firmware/daisy-bench/generated/
   ```
4. **Build** (libDaisy is built on the first run; add `REVERB_LINES=4` to build the lite-reverb lever):
   ```
   LIBDAISY_DIR=~/libDaisy pnpm bench:firmware
   ```
   Things to check on the first build, all written from memory and unverified:
   - the section sizes: `.llm_core_bss` should hold about 19 MB (the host build's static storage at 8 voices is 19.7 MB for the core: 2.8 MB Engine, 16.7 MB wavetables), in SDRAM, not in internal RAM;
   - **flash size (first-flash risk)**: libDaisy's default `BOOT_NONE` image must fit the **128 KB internal flash**. The core's code alone is about 130 KB on the host at -O0 / unstripped (`size build/core/llm_bench`: text 134692, x86 and not comparable, but a warning), plus libDaisy, newlib-nano and USB. `build.sh` reads the `FLASH` length from the linker script libDaisy will use and **fails the build** when text + data does not fit (`check-size.sh`), after printing the numbers. If it does not fit, the options are: `APP_TYPE=BOOT_SRAM` (app runs from the 512 KB AXI SRAM, loaded by the Daisy bootloader, flashed with `make program-boot`; note that `.data` and the SRAM region then also hold libDaisy's own RAM use) or `APP_TYPE=BOOT_QSPI` (app in the 8 MB QSPI flash, executed in place, slower instruction fetch that can distort the measurement), both through the Daisy bootloader (see libDaisy's docs for installing it); or a smaller `OPT`. `build.sh` knows the linker script names for all three from memory: check them;
   - that the memory region in the generated linker script is really named `SDRAM`, that `.init_array` is sorted by priority in libDaisy's linker script (the early-init hook below relies on it), and that libDaisy's `FLASH` region name matches what `check-size.sh` looks for (it fails with exit 2 when it does not find one);
   - that libDaisy's flags carry `-fno-exceptions -fno-rtti` and no fast-math: `build.sh` **refuses** the build otherwise (`check-flags.sh`, the same fast-math list as `scripts/check-no-fast-math.sh`).
5. **Flash**: hold BOOT, press RESET, then `make -C firmware/daisy-bench program-dfu LIBDAISY_DIR=~/libDaisy` (USB DFU).
6. **Run and capture**: the firmware waits for a serial terminal (`StartLog(true)`), runs, prints the report, and repeats it every 10 s. The run takes a few tens of seconds (the wavetable generation, then six runs of 5 s of audio).
   ```
   stty -F /dev/ttyACM0 raw && cat /dev/ttyACM0 | tee firmware/daisy-bench/capture.txt     # or screen / minicom
   ```
7. **Check**:
   ```
   pnpm bench:check firmware/daisy-bench/capture.txt
   ```
   It prints the per-module costs and the acceptance verdict (exit 0 accepted, 1 not, 2 unreadable). A host capture (`fw=host`) is always refused.
8. **Record** the figures (Patch, cycles per sample, share of the budget, wavetable ms, libDaisy commit, toolchain version, CPU clock) in the ticket and in `docs/testing.md`, replacing "to be measured", and tick the boxes the figures support. Repeat before each release.

### Known risks in the firmware design (where a first build is likely to need a fix)

- **SDRAM and static constructors.** The core's `Engine` is a static object with a constructor, in ~19 MB of `.bss`. That cannot live in internal RAM, so `core_sdram.lds.in` (filled in with the core sources by `gen-ldscript.sh`, from the one glob `core/src/*.cpp` the Makefile also uses) moves the core's `.bss` to SDRAM, matching the objects by their path `build/<name>.o`, which libDaisy's archive members cannot have. But SDRAM works only after board init, and static constructors run before `main()`. `main.cpp` therefore initialises the board in a `constructor(101)` hook (which runs before the core's default-priority constructors), builds the `DaisySeed` object by hand there, and clears the SDRAM section. If libDaisy's startup or linker script does not allow this, the alternatives are a custom startup that initialises SDRAM first, or (core change, not allowed for this ticket) heap-free `init()`-time placement of the big arrays.
- **SDRAM speed.** Wavetables and delay lines in SDRAM are slower than internal RAM. That is part of what is being measured. If it dominates, see the levers.
- **CPU clock.** The firmware boosts to 480 MHz (`Init(true)`) and reports `System::GetSysClkFreq()` (libDaisy's accessor, which reads the real system clock; `SystemCoreClock` can be stale after libDaisy's own clock setup). The budget is computed from the reported clock, so a 400 MHz board is judged against 400 MHz. `bench:check` **fails** if the reported clock is not 400 or 480 MHz, rather than using a wrong budget.
- **USB log line limit.** Lines are at most 120 characters (libDaisy's log buffer is 128), integers only (no float printf in newlib-nano).

## Levers when the figures are over budget (all to evaluate; none tried)

Use the per-module costs to choose. Anything that changes the sound must stay identical on every target ([Portability constraints](../../.scratch/llm-synth/spec.md), parity at -80 dB), so a lever that changes sound is a product decision, and web builds follow it.

1. **4-line reverb** (`REVERB_LINES=4`, already supported by the core as `LLM_REVERB_LINES=4`, tested by `effects_lite_test`). Compare `fx-only` and `voices-8` between the two builds, and listen to the difference. It changes the reverb's sound.
2. **Hot buffers into faster RAM.** Chorus line (32 KB) and the Limiter ring into DTCM, the reverb lines (8 x 64 KB; 4 lines fit AXI SRAM) into AXI SRAM, instead of SDRAM. Needs placement changes outside the core's sources (linker script patterns) if the core must stay untouched.
3. **Skip idle work in the core**: effects whose mix is 0 and whose tail has decayed, oscillator B, noise and FM when their level is 0, the second filter pole. Sound-identical if done right; a core change, so web gains it too.
4. **Control-rate transcendentals**: `pow`, `tan`, `exp`, `sin` calls per voice or per effect at the 32-sample tick, replaced by cheaper exact-enough forms. Not `-ffast-math`, which is forbidden.
5. **Wavetable read quality**: interpolation order and mip choice per voice.
6. **Compiler**: `-O2` against `-O3` or `-Os`, per file (not fast-math), and code in ITCM if libDaisy's linker script offers it.
7. **Fewer than 8 voices** on the Seed3 (a compile-time constant): a last resort and a product decision.
8. **Boot over 3 s**: precomputed wavetables shipped as an asset ([architecture, Engine startup](../../docs/architecture.md#engine-startup)), e.g. in the 8 MB QSPI flash.

Record every lever tried with its before and after figures in the ticket.
