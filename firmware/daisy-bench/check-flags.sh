#!/usr/bin/env bash
# Reads the firmware's compile lines on stdin (`make -n -B`) and refuses the build when
#  - a fast-math flag is in force (the same list as scripts/check-no-fast-math.sh, which it calls), or
#  - a C++ compile line lacks -fno-exceptions or -fno-rtti (ADR 0001: the core's language subset).
# usage: make -n -B ... | check-flags.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
text="$(cat)"
printf '%s\n' "$text" | bash "$here/../../scripts/check-no-fast-math.sh" --stdin "the Daisy firmware" || exit 1
# A C++ compile line: a compiler invocation of a .cpp file.
cpp="$(printf '%s\n' "$text" | grep -E -- '(g\+\+|c\+\+).* -c .*\.cpp' || true)"
if [ -z "$cpp" ]; then
  echo "check-flags: no C++ compile line found in the make output: cannot verify -fno-exceptions/-fno-rtti" >&2
  exit 1
fi
status=0
for flag in -fno-exceptions -fno-rtti; do
  missing="$(printf '%s\n' "$cpp" | grep -v -- "$flag" || true)"
  if [ -n "$missing" ]; then
    echo "check-flags: $flag is missing from a C++ compile line (ADR 0001):" >&2
    printf '%s\n' "$missing" | head -n 1 | cut -c1-200 >&2
    status=1
  fi
done
exit $status
