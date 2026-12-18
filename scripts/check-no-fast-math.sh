#!/usr/bin/env bash
# Fails if any compile command of a CMake build directory carries -ffast-math (or -Ofast, or one of its parts that
# change float results). Native and WASM must agree within -80 dB (docs/testing.md, Native <-> WASM parity).
# usage: scripts/check-no-fast-math.sh <build-dir>   (the build must have been configured with
# CMAKE_EXPORT_COMPILE_COMMANDS, which core/CMakeLists.txt turns on)
set -euo pipefail
db="${1:?usage: check-no-fast-math.sh <build-dir>}/compile_commands.json"
if [ ! -s "$db" ]; then
  echo "check-no-fast-math: $db is missing or empty" >&2
  exit 2
fi
if grep -Eq -e '-ffast-math|-Ofast|-funsafe-math-optimizations|-ffinite-math-only|-fassociative-math|-freciprocal-math' "$db"; then
  echo "check-no-fast-math: a fast-math flag is in the compile commands of $1:" >&2
  grep -Eo -e '-ffast-math|-Ofast|-funsafe-math-optimizations|-ffinite-math-only|-fassociative-math|-freciprocal-math' "$db" | sort -u >&2
  exit 1
fi
echo "check-no-fast-math: no fast-math flag in $db"
