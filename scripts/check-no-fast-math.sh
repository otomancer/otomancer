#!/usr/bin/env bash
# Fails if any compile command carries -ffast-math (or -Ofast, or one of its parts that change float results). Native
# and WASM must agree within -80 dB (docs/testing.md, Native <-> WASM parity).
# usage: scripts/check-no-fast-math.sh <build-dir>   (the build must have been configured with
#        CMAKE_EXPORT_COMPILE_COMMANDS, which core/CMakeLists.txt turns on)
#        scripts/check-no-fast-math.sh --stdin <label>   (compile lines on stdin, e.g. `make -n -B`; used by
#        firmware/daisy-bench/build.sh, so the Daisy build refuses the same flag set)
set -euo pipefail
flags='-ffast-math|-Ofast|-funsafe-math-optimizations|-ffinite-math-only|-fassociative-math|-freciprocal-math|/fp:fast'
if [ "${1:-}" = "--stdin" ]; then
  label="${2:-stdin}"
  text="$(cat)"
  if printf '%s' "$text" | grep -Eq -e "$flags"; then
    echo "check-no-fast-math: a fast-math flag is in the compile lines of $label:" >&2
    printf '%s' "$text" | grep -Eo -e "$flags" | sort -u >&2
    exit 1
  fi
  echo "check-no-fast-math: no fast-math flag in the compile lines of $label"
  exit 0
fi
db="${1:?usage: check-no-fast-math.sh <build-dir>}/compile_commands.json"
if [ ! -s "$db" ]; then
  echo "check-no-fast-math: $db is missing or empty" >&2
  exit 2
fi
if grep -Eq -e "$flags" "$db"; then
  echo "check-no-fast-math: a fast-math flag is in the compile commands of $1:" >&2
  grep -Eo -e "$flags" "$db" | sort -u >&2
  exit 1
fi
echo "check-no-fast-math: no fast-math flag in $db"
