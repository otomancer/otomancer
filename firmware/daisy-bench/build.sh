#!/usr/bin/env bash
# Opt-in build of the Daisy benchmark firmware (needs the ARM toolchain and libDaisy; not part of `pnpm build`).
#   LIBDAISY_DIR=/path/to/libDaisy bash firmware/daisy-bench/build.sh [REVERB_LINES=4]
# Run `pnpm test:core` and `pnpm bench:prepare` first (the firmware includes the generated Patch and note script).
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
# The core must never be built with fast-math (native <-> WASM parity, docs/testing.md): inspect the real compile lines.
if make -n -B "${MAKE_ARGS[@]}" | grep -E -- '-ffast-math|-Ofast|-funsafe-math-optimizations'; then
  echo "refusing to build: a fast-math flag is in force (lines above)" >&2
  exit 1
fi
# The core's language subset is -fno-exceptions -fno-rtti: confirm libDaisy's flags carry them (warn only).
make -n -B "${MAKE_ARGS[@]}" | grep -q -- '-fno-exceptions' || echo "warning: -fno-exceptions not seen in the compile lines" >&2
make -j"$(nproc)" "${MAKE_ARGS[@]}"
arm-none-eabi-size build/llm_synth_bench.elf
echo "built build/llm_synth_bench.bin; check that the section sizes above are plausible (README, step 4)"
