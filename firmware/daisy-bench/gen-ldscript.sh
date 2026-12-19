#!/usr/bin/env bash
# Writes the extra linker script that moves the core's .bss to SDRAM, from core_sdram.lds.in and the core sources, so the
# list of core objects lives in one place: the glob core/src/*.cpp (the same one core/CMakeLists.txt uses).
# usage: gen-ldscript.sh <core-src-dir> <build-dir> > out.lds
# Objects are matched by their build-directory path (build/c_api.o), which libDaisy's archive members cannot have.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
src="${1:?core source dir}"
build="${2:?build dir}"
objs=""
for f in "$src"/*.cpp; do
  name="$(basename "$f" .cpp)"
  objs+="    *${build}/${name}.o(.bss .bss.* COMMON)"$'\n'
done
awk -v objs="$objs" '{ if ($0 == "@CORE_OBJECTS@") printf "%s", objs; else print }' "$here/core_sdram.lds.in"
