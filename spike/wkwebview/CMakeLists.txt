# THROWAWAY spike for issue #34: a WKWebView window inside a CLAP and a VST3 on macOS (Apple Silicon, macOS 12 or later), with the
# webview in the host's process ("in-process") or in a helper process ("helper"). See README.md. Not part of the Plugin's build.
#   cmake -S spike/wkwebview -B build/wkspike -G Ninja && cmake --build build/wkspike && ctest --test-dir build/wkspike
# On other systems only the protocol test is built.
cmake_minimum_required(VERSION 3.21)
# Before project(): the deployment target and the architecture of the Mac that the owner has.
set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS version")
set(CMAKE_OSX_ARCHITECTURES "arm64" CACHE STRING "Architectures")
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_GENERATOR MATCHES "Xcode|Multi-Config")
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type")
endif()
project(wkspike VERSION 0.0.1 LANGUAGES C CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
enable_testing()

add_executable(protocol_test tests/protocol_test.cpp)
target_include_directories(protocol_test PRIVATE src)
add_test(NAME protocol COMMAND protocol_test)

if(NOT APPLE)
  message(STATUS "wkspike: not macOS, only the protocol test is built")
  return()
endif()

# clap-wrapper's macOS code is Objective-C++: enable the languages at the top level, as plugin/CMakeLists.txt does.
enable_language(OBJC OBJCXX)
set(CMAKE_OBJCXX_STANDARD 20)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_OBJCXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)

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
add_library(wkspike_view STATIC src/spike_view.mm)
target_include_directories(wkspike_view PUBLIC src)
target_include_directories(wkspike_view SYSTEM PUBLIC ${choc_SOURCE_DIR})
target_compile_options(wkspike_view PRIVATE -fobjc-arc -Wall -Wextra)
target_link_libraries(wkspike_view PUBLIC "-framework AppKit" "-framework WebKit" "-framework Security" "-framework Foundation")

add_executable(wkspike-helper src/helper_main.mm)
target_compile_options(wkspike-helper PRIVATE -fobjc-arc -Wall -Wextra)
target_link_libraries(wkspike-helper PRIVATE wkspike_view)
set_target_properties(wkspike-helper PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/helper)

# The two plugins: the same code, two identities (CLAP ids app.otomancer.spike.wkwebview-*, which the VST3 class UIDs derive from).
# The helper goes inside each bundle, beside the plugin's own executable (Contents/MacOS), so that a bundle is all there is to copy.
function(wkspike_plugin suffix helper outname)
  add_library(wkspike_impl_${suffix} STATIC src/spike_plugin.mm)
  target_compile_definitions(wkspike_impl_${suffix} PRIVATE SPIKE_HELPER=${helper})
  target_compile_options(wkspike_impl_${suffix} PRIVATE -fobjc-arc -Wall -Wextra)
  target_link_libraries(wkspike_impl_${suffix} PUBLIC wkspike_view clap)
  make_clapfirst_plugins(
    TARGET_NAME wkspike_${suffix}
    IMPL_TARGET wkspike_impl_${suffix}
    OUTPUT_NAME "${outname}"
    ENTRY_SOURCE src/entry.cpp
    BUNDLE_IDENTIFIER "app.otomancer.spike.wkwebview-${suffix}"
    BUNDLE_VERSION ${PROJECT_VERSION}
    PLUGIN_FORMATS CLAP VST3
    COPY_AFTER_BUILD FALSE
    ASSET_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)
  if(${helper})
    foreach(format clap vst3)
      add_dependencies(wkspike_${suffix}_${format} wkspike-helper)
      add_custom_command(TARGET wkspike_${suffix}_${format} POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E copy $<TARGET_FILE:wkspike-helper> $<TARGET_FILE_DIR:wkspike_${suffix}_${format}>/wkspike-helper
        VERBATIM)
    endforeach()
  endif()
endfunction()
wkspike_plugin(inproc 0 "OtomancerWKSpikeInproc")
wkspike_plugin(helper 1 "OtomancerWKSpikeHelper")

# The CI's host (tests/host_test.mm), run by the workflow on each .clap.
add_executable(host_test tests/host_test.mm)
target_include_directories(host_test PRIVATE src)
target_compile_options(host_test PRIVATE -fobjc-arc -Wall -Wextra)
target_link_libraries(host_test PRIVATE clap "-framework Cocoa")
