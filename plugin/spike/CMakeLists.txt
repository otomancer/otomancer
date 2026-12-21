# Throwaway spike (issue #1): a CLAP instrument whose window is a choc webview, in-process.
# Not part of `pnpm build`. Build: see README.md.
cmake_minimum_required(VERSION 3.20)
project(otomancer_choc_spike CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

include(FetchContent)
FetchContent_Declare(choc GIT_REPOSITORY https://github.com/Tracktion/choc.git
  GIT_TAG 80dac825ed75fc0d44dfe5cf79439f7b5344cbb4)
FetchContent_Declare(clap GIT_REPOSITORY https://github.com/free-audio/clap.git
  GIT_TAG e0657772aac32bb40ab383d9bc2e342ee77aab6a)
FetchContent_GetProperties(choc)
if(NOT choc_POPULATED)
  FetchContent_Populate(choc)
endif()
FetchContent_GetProperties(clap)
if(NOT clap_POPULATED)
  FetchContent_Populate(clap)
endif()

find_package(PkgConfig REQUIRED)
pkg_check_modules(GTK3 REQUIRED gtk+-3.0)
pkg_check_modules(WEBKIT2 REQUIRED webkit2gtk-4.1)
pkg_check_modules(X11 REQUIRED x11)

# The plugin links no GTK: the host may already have its own GDK in-process (Reaper does).
add_library(otomancer_spike MODULE src/plugin.cpp)
target_include_directories(otomancer_spike PRIVATE ${clap_SOURCE_DIR}/include)
target_link_libraries(otomancer_spike PRIVATE ${CMAKE_DL_LIBS})
target_compile_options(otomancer_spike PRIVATE -Wall -Wextra)
set_target_properties(otomancer_spike PROPERTIES PREFIX "" SUFFIX ".clap"
  OUTPUT_NAME "otomancer-choc-spike" CXX_VISIBILITY_PRESET hidden)

# The child process: its own GTK and choc webview.
add_executable(otomancer_spike_helper src/helper.cpp)
target_include_directories(otomancer_spike_helper PRIVATE ${choc_SOURCE_DIR})
target_include_directories(otomancer_spike_helper SYSTEM PRIVATE ${GTK3_INCLUDE_DIRS} ${WEBKIT2_INCLUDE_DIRS})
target_link_libraries(otomancer_spike_helper PRIVATE ${GTK3_LIBRARIES} ${WEBKIT2_LIBRARIES} ${X11_LIBRARIES})
target_compile_options(otomancer_spike_helper PRIVATE -Wall -Wextra)
set_target_properties(otomancer_spike_helper PROPERTIES OUTPUT_NAME "otomancer-choc-spike-helper")
