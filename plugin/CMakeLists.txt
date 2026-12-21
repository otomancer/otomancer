# The Plugin (ADR 0006, stage 0): CLAP and VST3 over the C++ core, built with clap-wrapper. Its own build tree:
#   cmake -S plugin -B build/plugin && cmake --build build/plugin && ctest --test-dir build/plugin
# (`pnpm build:plugin`, `pnpm test:plugin`). The first configure downloads clap-wrapper, the CLAP headers and the VST3 SDK.
cmake_minimum_required(VERSION 3.21)
# The Plugin shares one version number with the web app (ADR 0006); the CLAP descriptor and the bundle carry it.
project(otomancer_plugin VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)
# No -ffast-math anywhere, as in the core: scripts/check-no-fast-math.sh inspects the compile commands.
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
enable_testing()

# clap-wrapper v0.18.0, pinned by commit; it downloads the CLAP headers and the VST3 SDK it needs by itself.
set(CLAP_WRAPPER_DOWNLOAD_DEPENDENCIES ON CACHE BOOL "" FORCE)
set(CLAP_WRAPPER_COPY_AFTER_BUILD OFF CACHE BOOL "" FORCE)
include(FetchContent)
FetchContent_Declare(clap-wrapper GIT_REPOSITORY https://github.com/free-audio/clap-wrapper.git
  GIT_TAG c3a2531a5e66572b4246fc64271e2103d0de37bb)
FetchContent_MakeAvailable(clap-wrapper)

# The core's library only: its own tests and tools are not built here.
add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/../core core EXCLUDE_FROM_ALL)

# The Factory Patches as preset states, embedded in the Plugin: generated from content/factory by the build (never edited by hand,
# docs/plugin-presets.md). A new or changed Factory Patch file regenerates it.
find_program(NODE_EXECUTABLE node REQUIRED)
file(GLOB FACTORY_PATCH_FILES CONFIGURE_DEPENDS ${CMAKE_CURRENT_SOURCE_DIR}/../content/factory/*.json)
set(FACTORY_PRESETS_CPP ${CMAKE_CURRENT_BINARY_DIR}/generated/factory_presets.cpp)
add_custom_command(
  OUTPUT ${FACTORY_PRESETS_CPP}
  COMMAND ${NODE_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/gen-plugin-presets.ts ${FACTORY_PRESETS_CPP}
  DEPENDS ${FACTORY_PATCH_FILES} ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/gen-plugin-presets.ts
          ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/lib/pluginPresets.ts
  COMMENT "Generating the Factory Patch presets"
  VERBATIM)

# Everything the plugin does, as a static library: the entry points, no export. The tests link it directly.
add_library(otomancer_plugin_impl STATIC src/instrument.cpp src/plugin.cpp ${FACTORY_PRESETS_CPP})
target_include_directories(otomancer_plugin_impl PUBLIC src ${CMAKE_CURRENT_SOURCE_DIR}/../core/src)
target_link_libraries(otomancer_plugin_impl PUBLIC otomancer_core clap)
target_compile_definitions(otomancer_plugin_impl PUBLIC OTOMANCER_VERSION="${PROJECT_VERSION}")
if(MSVC)
  target_compile_options(otomancer_plugin_impl PRIVATE /W3)
else()
  target_compile_options(otomancer_plugin_impl PRIVATE -Wall -Wextra -Wpedantic -Werror)
endif()

# CLAP id app.otomancer.otomancer (ADR 0006). The VST3 class UID is the one clap-wrapper derives from it; tests/identity_test pins it.
make_clapfirst_plugins(
  TARGET_NAME otomancer
  IMPL_TARGET otomancer_plugin_impl
  OUTPUT_NAME "Otomancer"
  ENTRY_SOURCE src/entry.cpp
  BUNDLE_IDENTIFIER "app.otomancer.otomancer"
  BUNDLE_VERSION ${PROJECT_VERSION}
  PLUGIN_FORMATS CLAP VST3
  COPY_AFTER_BUILD FALSE
  ASSET_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)

add_subdirectory(tests)
