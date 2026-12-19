#!/usr/bin/env bash
# Opt-in build of the Daisy benchmark firmware (needs the ARM toolchain and libDaisy; not part of `pnpm build`).
#   LIBDAISY_DIR=/path/to/libDaisy bash firmware/daisy-bench/build.sh [REVERB_LINES=4] [APP_TYPE=BOOT_SRAM]
# Run `pnpm test:core` and `pnpm bench:prepare` first (the firmware includes the generated Patch and note script).
# NOT RUN YET: written without the ARM toolchain at hand.
set -euo pipefail
cd "$(dirname "$0")"
: "${LIBDAISY_DIR:?set LIBDAISY_DIR to your libDaisy checkout (git clone --recursive https://github.com/electro-smith/libDaisy)}"
LIBDAISY_DIR="$(cd "$LIBDAISY_DIR" && pwd)"
command -v arm-none-eabi-gcc >/dev/null || { echo "arm-none-eabi-gcc not found: install the Arm GNU toolchain (README, step 2)" >&2; exit 2; }
for f in generated/patch_blob.h generated/note_script.h generated/patch_schema.h; do
  [ -f "$f" ] || { echo "$f is missing: run 'pnpm bench:prepare' from the repository root" >&2; exit 2; }
done
[ -f "$LIBDAISY_DIR/build/libdaisy.a" ] || make -C "$LIBDAISY_DIR" -j"$(nproc)"

MAKE_ARGS=(LIBDAISY_DIR="$LIBDAISY_DIR" "$@")
# The core's rules, enforced on the real compile lines: no fast-math (the list of scripts/check-no-fast-math.sh) and
# -fno-exceptions -fno-rtti (ADR 0001). A missing flag is a refusal.
make -n -B "${MAKE_ARGS[@]}" | bash check-flags.sh

# Which linker script libDaisy will use, for the flash size check (APP_TYPE decides; BOOT_NONE is the default).
app_type=BOOT_NONE
for a in "$@"; do case "$a" in APP_TYPE=*) app_type="${a#APP_TYPE=}" ;; esac; done
case "$app_type" in
  BOOT_NONE) lds="$LIBDAISY_DIR/core/STM32H750IB_flash.lds" ;;
  BOOT_SRAM) lds="$LIBDAISY_DIR/core/STM32H750IB_sram.lds" ;;
  BOOT_QSPI) lds="$LIBDAISY_DIR/core/STM32H750IB_qspi.lds" ;;
  *) echo "unknown APP_TYPE $app_type" >&2; exit 2 ;;
esac
echo "APP_TYPE=$app_type, linker script $lds: the default BOOT_NONE image must fit the 128 KB internal flash (README, first-flash risks)"

make -j"$(nproc)" "${MAKE_ARGS[@]}"
arm-none-eabi-size build/llm_synth_bench.elf | tee /dev/stderr | bash check-size.sh "$lds"
echo "built build/llm_synth_bench.bin. Also check that .llm_core_bss (about 19 MB) is in SDRAM: arm-none-eabi-objdump -h build/llm_synth_bench.elf"
