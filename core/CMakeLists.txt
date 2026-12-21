cmake_minimum_required(VERSION 3.20)
project(otomancer_core CXX)

# The core's language subset (ADR 0001): C++20, no exceptions, no RTTI, float32.
# No -ffast-math on any target: native and WASM output must agree closely enough for the parity test (-80 dB).
# Enforced twice: the check below stops configuring, and scripts/check-no-fast-math.sh inspects the real compile commands.
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
# The compile commands are what scripts/check-no-fast-math.sh inspects after the build.
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
if(MSVC)
  # The Windows build of the Plugin (CI, unverified locally): MSVC has no -fno-exceptions and does not take the GCC warning flags.
  add_compile_options(/W3 /GR-)
else()
  add_compile_options(-fno-exceptions -fno-rtti -Wall -Wextra -Wpedantic -Werror)
endif()

# Check the global flags and the flags of every configuration (Debug, Release, ...).
set(_flag_vars CMAKE_CXX_FLAGS CMAKE_CXX_FLAGS_DEBUG CMAKE_CXX_FLAGS_RELEASE
    CMAKE_CXX_FLAGS_RELWITHDEBINFO CMAKE_CXX_FLAGS_MINSIZEREL)
foreach(_cfg IN LISTS CMAKE_CONFIGURATION_TYPES)
  string(TOUPPER "${_cfg}" _cfg_upper)
  list(APPEND _flag_vars CMAKE_CXX_FLAGS_${_cfg_upper})
endforeach()
if(CMAKE_BUILD_TYPE)
  string(TOUPPER "${CMAKE_BUILD_TYPE}" _bt_upper)
  list(APPEND _flag_vars CMAKE_CXX_FLAGS_${_bt_upper})
endif()
list(REMOVE_DUPLICATES _flag_vars)
foreach(_var IN LISTS _flag_vars)
  if("${${_var}}" MATCHES "fast-math|Ofast")
    message(FATAL_ERROR "-ffast-math / -Ofast must not be used (found in ${_var}; docs/testing.md, native <-> WASM parity)")
  endif()
endforeach()

enable_testing()

# Build-time schema generation: the Patch schema definition in schema/ is the single source.
find_program(NODE_EXECUTABLE node REQUIRED)
set(SCHEMA_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../schema)
set(GEN_DIR ${CMAKE_CURRENT_BINARY_DIR}/generated)
file(GLOB_RECURSE SCHEMA_SOURCES CONFIGURE_DEPENDS ${SCHEMA_DIR}/src/*.ts)
add_custom_command(
  OUTPUT ${GEN_DIR}/patch_schema.h ${GEN_DIR}/mapping-fixture.txt
  COMMAND ${NODE_EXECUTABLE} ${SCHEMA_DIR}/src/cli.ts --out ${GEN_DIR}
  DEPENDS ${SCHEMA_SOURCES} ${CMAKE_CURRENT_SOURCE_DIR}/../docs/patch-schema.md
  COMMENT "Generating the Patch schema outputs"
  VERBATIM)
add_custom_target(schema_generated DEPENDS ${GEN_DIR}/patch_schema.h ${GEN_DIR}/mapping-fixture.txt)

add_library(otomancer_schema INTERFACE)
add_dependencies(otomancer_schema schema_generated)
target_include_directories(otomancer_schema INTERFACE ${GEN_DIR})

# The DSP core itself: plain C++20 sources behind the C ABI in include/otomancer.h.
file(GLOB CORE_SOURCES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/src/*.cpp)
add_library(otomancer_core STATIC ${CORE_SOURCES})
target_include_directories(otomancer_core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/include)
target_link_libraries(otomancer_core PUBLIC otomancer_schema)


if(EMSCRIPTEN)
  # The web build: a standalone .wasm with no Emscripten JS glue and no imports, instantiated by the
  # hand-written AudioWorkletProcessor. Single-threaded, no shared memory, fixed memory size.
  add_executable(otomancer_core_wasm wasm/entry.cpp)
  set_target_properties(otomancer_core_wasm PROPERTIES OUTPUT_NAME otomancer_core SUFFIX ".wasm")
  target_link_libraries(otomancer_core_wasm PRIVATE otomancer_core)
  set(_exports llm_max_voices llm_init llm_patch_buffer llm_patch_size llm_load_patch llm_load_patch_sized llm_set_param llm_param_count llm_effective_param
      llm_note_on llm_note_off llm_all_notes_off llm_pitch_bend llm_mod_wheel llm_set_macro
      llm_morph_engage llm_morph_leave llm_morph_position llm_morph_position_now llm_morph_engaged llm_morph_side llm_capture_buffer llm_capture llm_capture_dropped llm_current_tempo
      llm_set_tempo_override llm_set_clock llm_use_internal_clock llm_transport llm_set_latch llm_seed llm_pattern_running llm_transport_playing llm_pattern_step
      llm_process llm_active_voices llm_scratch llm_max_block_frames)
  list(TRANSFORM _exports PREPEND "_")
  list(JOIN _exports "," _exports_csv)
  target_link_options(otomancer_core_wasm PRIVATE
    --no-entry -sSTANDALONE_WASM=1 -sFILESYSTEM=0 -sALLOW_MEMORY_GROWTH=0 -sINITIAL_MEMORY=33554432
    -sSTACK_SIZE=65536 -sERROR_ON_UNDEFINED_SYMBOLS=1 "-sEXPORTED_FUNCTIONS=${_exports_csv}")
else()
  add_executable(schema_test tests/schema_test.cpp)
  target_link_libraries(schema_test PRIVATE otomancer_schema)
  add_test(NAME schema_test COMMAND schema_test)

  add_executable(mapping_test tests/mapping_test.cpp)
  target_link_libraries(mapping_test PRIVATE otomancer_schema)
  add_test(NAME mapping_test COMMAND mapping_test ${GEN_DIR}/mapping-fixture.txt)

  # Compile test: the generated header builds in the core's language subset, and the flags really are in force.
  add_executable(subset_check tests/subset_check.cpp)
  target_link_libraries(subset_check PRIVATE otomancer_schema)
  add_test(NAME subset_check COMMAND subset_check)

  # The wavetables are tested through their own interface (src/wavetables.h), not only through the C ABI.
  add_executable(wavetable_test tests/wavetable_test.cpp)
  target_include_directories(wavetable_test PRIVATE src)
  target_link_libraries(wavetable_test PRIVATE otomancer_core)
  add_test(NAME wavetable_test COMMAND wavetable_test)

  add_executable(oscillator_test tests/oscillator_test.cpp)
  target_link_libraries(oscillator_test PRIVATE otomancer_core)
  add_test(NAME oscillator_test COMMAND oscillator_test)

  # The effects chain through its own interface (src/effects.h), at 8 reverb lines and at the 4-line lite option.
  add_executable(effects_test tests/effects_test.cpp)
  target_include_directories(effects_test PRIVATE src)
  target_link_libraries(effects_test PRIVATE otomancer_core)
  add_test(NAME effects_test COMMAND effects_test)

  add_executable(effects_lite_test tests/effects_test.cpp src/effects.cpp src/modulation.cpp)
  target_include_directories(effects_lite_test PRIVATE src)
  target_compile_definitions(effects_lite_test PRIVATE LLM_REVERB_LINES=4 LLM_REVERB_LINES_TEST_EXPECTED=4)
  add_test(NAME effects_lite_test COMMAND effects_lite_test)

  # Loading a blob of an older schemaVersion (append-only layout, docs/adr/0003), with a simulated schema bump.
  add_executable(blob_load_test tests/blob_load_test.cpp)
  target_include_directories(blob_load_test PRIVATE src)
  target_link_libraries(blob_load_test PRIVATE otomancer_schema)
  add_test(NAME blob_load_test COMMAND blob_load_test)

  # Licensing guard: only MIT DaisySP modules may be vendored; the LGPL submodule must not be in the tree.
  add_test(NAME no_lgpl_vendored
           COMMAND sh -c "test -z \"$(find ${CMAKE_CURRENT_SOURCE_DIR}/.. \\( -name node_modules -o -name build -o -name .git \\) -prune -o -ipath '*daisysp*lgpl*' -print)\"")

  add_executable(fx_chain_test tests/fx_chain_test.cpp)
  target_link_libraries(fx_chain_test PRIVATE otomancer_core)
  add_test(NAME fx_chain_test COMMAND fx_chain_test)

  add_executable(filter_test tests/filter_test.cpp)
  target_link_libraries(filter_test PRIVATE otomancer_core)
  add_test(NAME filter_test COMMAND filter_test)

  add_executable(voice_test tests/voice_test.cpp)
  target_link_libraries(voice_test PRIVATE otomancer_core)
  add_test(NAME voice_test COMMAND voice_test)

  add_executable(modulation_test tests/modulation_test.cpp)
  target_link_libraries(modulation_test PRIVATE otomancer_core)
  add_test(NAME modulation_test COMMAND modulation_test)

  # Macros through the C ABI: the effective-value formula, smoothing, and that offsets reach the sound.
  add_executable(macro_test tests/macro_test.cpp)
  target_link_libraries(macro_test PRIVATE otomancer_core)
  add_test(NAME macro_test COMMAND macro_test)

  # Morph and Capture through the C ABI: the blend rules, the position sweep and the Capture rules.
  add_executable(morph_test tests/morph_test.cpp)
  target_link_libraries(morph_test PRIVATE otomancer_core)
  add_test(NAME morph_test COMMAND morph_test)

  # The Pattern through the C ABI, with the test-only event trace.
  add_executable(pattern_test tests/pattern_test.cpp)
  target_link_libraries(pattern_test PRIVATE otomancer_core)
  add_test(NAME pattern_test COMMAND pattern_test)

  # Golden event traces (tests/golden): each mode, every arp order, sequence with probability, drone, tempo override, Latch.
  add_executable(pattern_golden_test tests/pattern_golden_test.cpp)
  target_link_libraries(pattern_golden_test PRIVATE otomancer_core)
  add_test(NAME pattern_golden_test COMMAND pattern_golden_test ${CMAKE_CURRENT_SOURCE_DIR}/tests/golden)

  add_executable(synth_test tests/synth_test.cpp)
  target_link_libraries(synth_test PRIVATE otomancer_core)
  add_test(NAME synth_test COMMAND synth_test)

  # Offline tools (native only): the render CLI and the BS.1770 measurement it uses live in tools/render.
  add_executable(loudness_test tests/loudness_test.cpp)
  target_include_directories(loudness_test PRIVATE tools/render)
  add_test(NAME loudness_test COMMAND loudness_test)

  add_executable(event_script_test tests/event_script_test.cpp)
  target_include_directories(event_script_test PRIVATE tools/render)
  add_test(NAME event_script_test COMMAND event_script_test)

  add_executable(render_test tests/render_test.cpp)
  target_include_directories(render_test PRIVATE tools/render)
  target_link_libraries(render_test PRIVATE otomancer_core)
  add_test(NAME render_test COMMAND render_test)

  # The render CLI: build/core/llm_render.
  add_executable(llm_render tools/render/main.cpp)
  target_include_directories(llm_render PRIVATE tools/render)
  target_link_libraries(llm_render PRIVATE otomancer_core)

  add_executable(no_heap_test tests/no_heap_test.cpp)
  target_link_libraries(no_heap_test PRIVATE otomancer_core)
  add_test(NAME no_heap_test COMMAND no_heap_test)
  # Daisy benchmark (firmware/daisy-bench): the platform-independent runner, tested on the host with a fake cycle counter.
  # llm_bench is the host build of the same runner at 8 voices (the Daisy polyphony), compiling the core sources directly.
  # Native timings are not Daisy figures. The firmware itself needs the ARM toolchain and stays out of this build.
  set(BENCH_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../firmware/daisy-bench)
  add_executable(bench_runner_test ${BENCH_DIR}/host/bench_runner_test.cpp ${BENCH_DIR}/src/bench_runner.cpp)
  target_include_directories(bench_runner_test PRIVATE ${BENCH_DIR}/src src tests)
  target_link_libraries(bench_runner_test PRIVATE otomancer_core)
  add_test(NAME bench_runner_test COMMAND bench_runner_test)

  add_executable(llm_bench ${BENCH_DIR}/host/llm_bench.cpp ${BENCH_DIR}/src/bench_runner.cpp ${CORE_SOURCES})
  target_compile_definitions(llm_bench PRIVATE LLM_MAX_VOICES=8)
  target_compile_options(llm_bench PRIVATE -O2)  # the native ranking should not be an -O0 ranking (still no fast-math)
  target_include_directories(llm_bench PRIVATE ${BENCH_DIR}/src src include)
  target_link_libraries(llm_bench PRIVATE otomancer_schema)

  # The firmware's main.cpp, compiled (not linked) against HOST STUBS of libDaisy: a syntax and type check only.
  add_library(daisy_bench_main_check OBJECT ${BENCH_DIR}/src/main.cpp)
  target_compile_definitions(daisy_bench_main_check PRIVATE LLM_MAX_VOICES=8)
  target_include_directories(daisy_bench_main_check PRIVATE ${BENCH_DIR}/src ${BENCH_DIR}/stubs ${BENCH_DIR}/host/syntax_fixture src include)
  target_link_libraries(daisy_bench_main_check PRIVATE otomancer_schema)
endif()
