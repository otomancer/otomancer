#!/usr/bin/env bash
# Builds the core as a standalone .wasm with single-threaded Emscripten (no -sAUDIO_WORKLET, no -ffast-math).
# Output: build/wasm/otomancer_core.wasm, copied to web/public/ for the app. CI puts emcc on PATH (pinned 7.0.5);
# locally, ~/emsdk is sourced when emcc is not already available.
set -euo pipefail
cd "$(dirname "$0")/.."
if ! command -v emcmake >/dev/null 2>&1 && [ -f "$HOME/emsdk/emsdk_env.sh" ]; then
  # shellcheck disable=SC1091
  EMSDK_QUIET=1 source "$HOME/emsdk/emsdk_env.sh" >/dev/null
fi
emcmake cmake -S core -B build/wasm -DCMAKE_BUILD_TYPE=Release
cmake --build build/wasm
bash scripts/check-no-fast-math.sh build/wasm
mkdir -p web/public
cp build/wasm/otomancer_core.wasm web/public/otomancer_core.wasm
ls -l web/public/otomancer_core.wasm
