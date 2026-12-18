cmake_minimum_required(VERSION 3.20)
project(llm_synth_core CXX)

# The core's language subset (ADR 0001): C++20, no exceptions, no RTTI, float32.
# No -ffast-math on any target: native and WASM output must agree bit-for-bit enough for the parity test.
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
add_compile_options(-fno-exceptions -fno-rtti -Wall -Wextra -Wpedantic -Werror)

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

add_library(llm_synth_schema INTERFACE)
add_dependencies(llm_synth_schema schema_generated)
target_include_directories(llm_synth_schema INTERFACE ${GEN_DIR})

add_executable(schema_test tests/schema_test.cpp)
target_link_libraries(schema_test PRIVATE llm_synth_schema)
add_test(NAME schema_test COMMAND schema_test)

add_executable(mapping_test tests/mapping_test.cpp)
target_link_libraries(mapping_test PRIVATE llm_synth_schema)
add_test(NAME mapping_test COMMAND mapping_test ${GEN_DIR}/mapping-fixture.txt)

# Compile test: the generated header builds in the core's language subset, and the flags really are in force.
add_executable(subset_check tests/subset_check.cpp)
target_link_libraries(subset_check PRIVATE llm_synth_schema)
add_test(NAME subset_check COMMAND subset_check)
