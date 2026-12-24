# THROWAWAY spike for issue #29: a WebView2 window inside a CLAP and a VST3 on Windows, with the webview in the host's process
# ("in-process") or in a helper process ("helper"). See README.md. Not part of the Plugin's build.
#   cmake -S spike/webview2 -B build/wv2spike -G Ninja && cmake --build build/wv2spike && ctest --test-dir build/wv2spike
# On other systems only the protocol test is built.
cmake_minimum_required(VERSION 3.21)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_GENERATOR MATCHES "Visual Studio|Xcode|Multi-Config")
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type")
endif()
project(wv2spike VERSION 0.0.1 LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

add_executable(protocol_test tests/protocol_test.cpp)
target_include_directories(protocol_test PRIVATE src)
add_test(NAME protocol COMMAND protocol_test)

if(NOT WIN32)
  message(STATUS "wv2spike: not Windows, only the protocol test is built")
  return()
endif()

# One static MSVC runtime for everything that links into the plugins, the one clap-wrapper chooses for itself.
if(MSVC AND NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()

# The same pins as plugin/CMakeLists.txt.
set(CLAP_WRAPPER_DOWNLOAD_DEPENDENCIES ON CACHE BOOL "" FORCE)
set(CLAP_WRAPPER_COPY_AFTER_BUILD OFF CACHE BOOL "" FORCE)
include(FetchContent)
FetchContent_Declare(clap-wrapper GIT_REPOSITORY https://github.com/free-audio/clap-wrapper.git
  GIT_TAG c3a2531a5e66572b4246fc64271e2103d0de37bb)
FetchContent_MakeAvailable(clap-wrapper)
FetchContent_Declare(choc GIT_REPOSITORY https://github.com/Tracktion/choc.git
  GIT_TAG 80dac825ed75fc0d44dfe5cf79439f7b5344cbb4 SOURCE_SUBDIR no-cmake-here)
FetchContent_MakeAvailable(choc)

# The webview and its page, shared by the plugin (in-process) and the helper.
add_library(wv2spike_view STATIC src/spike_view.cpp)
target_include_directories(wv2spike_view PUBLIC src)
target_include_directories(wv2spike_view SYSTEM PUBLIC ${choc_SOURCE_DIR})
target_link_libraries(wv2spike_view PUBLIC ole32 shell32 shlwapi user32 advapi32 gdi32)

add_executable(wv2spike-helper WIN32 src/helper_main.cpp)
target_link_libraries(wv2spike-helper PRIVATE wv2spike_view)
set_target_properties(wv2spike-helper PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)

# The two plugins: the same code, two identities (CLAP ids app.otomancer.spike.webview2-*, which the VST3 class UIDs derive from).
function(wv2spike_plugin suffix helper outname)
  add_library(wv2spike_impl_${suffix} STATIC src/spike_plugin.cpp)
  target_compile_definitions(wv2spike_impl_${suffix} PRIVATE SPIKE_HELPER=${helper})
  target_link_libraries(wv2spike_impl_${suffix} PUBLIC wv2spike_view clap)
  make_clapfirst_plugins(
    TARGET_NAME wv2spike_${suffix}
    IMPL_TARGET wv2spike_impl_${suffix}
    OUTPUT_NAME "${outname}"
    ENTRY_SOURCE src/entry.cpp
    BUNDLE_IDENTIFIER "app.otomancer.spike.webview2-${suffix}"
    BUNDLE_VERSION ${PROJECT_VERSION}
    PLUGIN_FORMATS CLAP VST3
    COPY_AFTER_BUILD FALSE
    ASSET_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)
  set_target_properties(wv2spike_${suffix}_clap wv2spike_${suffix}_vst3 PROPERTIES LIBRARY_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)
endfunction()
wv2spike_plugin(inproc 0 "Otomancer WV2 Spike (in-process)")
wv2spike_plugin(helper 1 "Otomancer WV2 Spike (helper process)")
add_dependencies(wv2spike_helper_clap wv2spike-helper)
add_dependencies(wv2spike_helper_vst3 wv2spike-helper)
