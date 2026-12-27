# The Plugin (ADR 0006, stage 0): CLAP and VST3 over the C++ core, built with clap-wrapper. Its own build tree:
#   cmake -S plugin -B build/plugin && cmake --build build/plugin && ctest --test-dir build/plugin
# (`pnpm build:plugin`, `pnpm test:plugin`). The first configure downloads clap-wrapper, the CLAP headers and the VST3 SDK.
cmake_minimum_required(VERSION 3.21)
# macOS 12 or later (ADR 0006); std::filesystem needs more than clap-wrapper's own default (10.13). Set before project().
set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0" CACHE STRING "Minimum macOS version")
# Apple Silicon only (ADR 0006): every Mach-O of the Plugin, the window's helper included, is arm64, never universal.
set(CMAKE_OSX_ARCHITECTURES "arm64" CACHE STRING "Architectures")
# The Plugin shares one version number with the web app (ADR 0006); the CLAP descriptor and the bundle carry it.
# Release unless asked otherwise. Before project(): with MSVC and Ninja, project() itself makes the build type Debug.
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_GENERATOR MATCHES "Visual Studio|Xcode|Multi-Config")
  set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type")
endif()
project(otomancer_plugin VERSION 1.2.0 LANGUAGES C CXX)

# clap-wrapper's macOS code is Objective-C++: enable the languages here, at the top level (enabled from inside its own directory, CMake
# generates no rule to compile them: "CMAKE_OBJCXX_COMPILE_OBJECT" missing).
if(APPLE)
  enable_language(OBJC OBJCXX)
endif()

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)
set(CMAKE_CXX_VISIBILITY_PRESET hidden)
set(CMAKE_VISIBILITY_INLINES_HIDDEN ON)
# No -ffast-math anywhere, as in the core: scripts/check-no-fast-math.sh inspects the compile commands.
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)
message(STATUS "Otomancer: build type '${CMAKE_BUILD_TYPE}', generator ${CMAKE_GENERATOR}")
# Windows: one MSVC runtime for everything that links into the Plugin, the static one clap-wrapper chooses for itself. It sets that in its
# own directory scope only, so our targets would default to the DLL runtime and the link fails (LNK2038).
if(MSVC AND NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
  set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
endif()
enable_testing()

# clap-wrapper v0.18.0, pinned by commit; it downloads the CLAP headers and the VST3 SDK it needs by itself.
set(CLAP_WRAPPER_DOWNLOAD_DEPENDENCIES ON CACHE BOOL "" FORCE)
set(CLAP_WRAPPER_COPY_AFTER_BUILD OFF CACHE BOOL "" FORCE)
include(FetchContent)
FetchContent_Declare(clap-wrapper GIT_REPOSITORY https://github.com/free-audio/clap-wrapper.git
  GIT_TAG c3a2531a5e66572b4246fc64271e2103d0de37bb)
FetchContent_MakeAvailable(clap-wrapper)

# choc (header-only), pinned by commit: the JSON of the window's messages, and on Linux the webview of its helper process.
FetchContent_Declare(choc GIT_REPOSITORY https://github.com/Tracktion/choc.git
  GIT_TAG 80dac825ed75fc0d44dfe5cf79439f7b5344cbb4 SOURCE_SUBDIR no-cmake-here)
FetchContent_MakeAvailable(choc)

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

# The window's platform part (src/gui/window_backend.h): everything else of the window is shared by the three OSs. Linux: a helper process
# that holds the webview. Windows: a WebView2 webview in the host's own process. macOS: a helper process too, whose borderless panel is kept
# over the host's view.
if(UNIX AND NOT APPLE)
  set(WINDOW_BACKEND_SOURCE src/gui/helper_process_window.cpp src/gui/main_thread_timer_none.cpp)
elseif(WIN32)
  set(WINDOW_BACKEND_SOURCE src/gui/webview2_window.cpp src/gui/main_thread_timer_win32.cpp)
else()
  # macOS: the window is a panel in a helper process, kept over the host's view (src/gui/macos_window.mm, helper_macos.mm).
  set(WINDOW_BACKEND_SOURCE src/gui/macos_window.mm src/gui/main_thread_timer_macos.cpp)
endif()

# Everything the plugin does, as a static library: the entry points, no export. The tests link it directly.
# The channel to a helper process is shared by the two platforms whose window is one.
if(UNIX)
  list(APPEND WINDOW_BACKEND_SOURCE src/gui/helper_channel.cpp)
endif()

add_library(otomancer_plugin_impl STATIC src/instrument.cpp src/plugin.cpp src/ui_bridge.cpp src/gui/gui.cpp src/gui/window_size.cpp src/gui/window_message.cpp src/gui/panel_protocol.cpp ${WINDOW_BACKEND_SOURCE} src/ui_log.cpp src/library_folder.cpp src/settings_file.cpp src/key_vault.cpp ${FACTORY_PRESETS_CPP})
target_include_directories(otomancer_plugin_impl PUBLIC src src/gui ${CMAKE_CURRENT_SOURCE_DIR}/../core/src)
target_include_directories(otomancer_plugin_impl SYSTEM PUBLIC ${choc_SOURCE_DIR})
find_package(Threads REQUIRED)  # the settings file is watched for another process's changes (src/settings_file.cpp)
target_link_libraries(otomancer_plugin_impl PUBLIC otomancer_core clap Threads::Threads)
if(WIN32)
  # choc's WebView2 (the loader is embedded in it) and the window's Win32 calls; the page is the embedded assets (below).
  target_link_libraries(otomancer_plugin_impl PUBLIC otomancer_ui_assets_lib ole32 oleaut32 shell32 shlwapi user32 advapi32 gdi32)
endif()
if(APPLE)
  # The Plugin's side of the window is Objective-C++ (AppKit), with no WebKit: the webview is the helper's.
  target_link_libraries(otomancer_plugin_impl PUBLIC "-framework AppKit")
  # The keys are kept in the login Keychain (src/key_vault.cpp: the legacy SecItem/SecAccess calls, which an unsigned program can use).
  target_link_libraries(otomancer_plugin_impl PUBLIC "-framework Security" "-framework CoreFoundation")
  set_source_files_properties(src/gui/macos_window.mm PROPERTIES COMPILE_OPTIONS "-fobjc-arc;-Wno-deprecated-declarations;-Wno-pedantic")
endif()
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
if(WIN32)
  # clap-wrapper puts the two in assets/CLAP and assets/VST3 on Windows; the scripts (check-plugin, package-plugin) expect them
  # side by side as on the other OSs.
  set_target_properties(otomancer_clap otomancer_vst3 PROPERTIES LIBRARY_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)
endif()

# The page of the window (docs/plugin-window.md), embedded as a generated source: shared by every platform's webview, not Linux's alone.
# `pnpm --filter @otomancer/web build:plugin-ui` builds it from web/ and gen-plugin-ui.ts turns it into src/gui/ui_assets.h's data.
# The library below is built on all three OSs (CI has pnpm and node on each), so that the Windows window (#31) only links it.
find_program(PNPM_EXECUTABLE pnpm REQUIRED)

set(WEB_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../web)
file(GLOB_RECURSE UI_SOURCES CONFIGURE_DEPENDS ${WEB_DIR}/src/*.ts ${WEB_DIR}/src/*.svelte ${WEB_DIR}/src/*.css ${WEB_DIR}/messages/*.json
     ${CMAKE_CURRENT_SOURCE_DIR}/../schema/src/*.ts ${CMAKE_CURRENT_SOURCE_DIR}/../content/factory/*.json)
list(FILTER UI_SOURCES EXCLUDE REGEX "/web/src/paraglide/")  # regenerated by every build of the page
set(UI_ASSETS_CPP ${CMAKE_CURRENT_BINARY_DIR}/generated/ui_assets.cpp)
add_custom_command(
  OUTPUT ${UI_ASSETS_CPP}
  COMMAND ${PNPM_EXECUTABLE} --filter @otomancer/web build:plugin-ui
  COMMAND ${NODE_EXECUTABLE} ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/gen-plugin-ui.ts ${WEB_DIR}/dist-plugin ${UI_ASSETS_CPP}
  DEPENDS ${UI_SOURCES} ${WEB_DIR}/plugin.html ${WEB_DIR}/vite.plugin.config.ts ${WEB_DIR}/package.json
          ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/gen-plugin-ui.ts ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/lib/pluginUi.ts
  WORKING_DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR}/..
  COMMENT "Building the Plugin window's page"
  VERBATIM)

# One target owns the generated file, so that the webview modules and the library below do not run its command twice in a parallel build.
add_custom_target(otomancer_ui_assets DEPENDS ${UI_ASSETS_CPP})
add_library(otomancer_ui_assets_lib STATIC ${UI_ASSETS_CPP})
add_dependencies(otomancer_ui_assets_lib otomancer_ui_assets)
target_include_directories(otomancer_ui_assets_lib PUBLIC src/gui)

# The window (docs/plugin-window.md): on Linux a helper process holds the webview, so that the Plugin links no GTK. It sits beside the
# .clap and inside the .vst3 bundle, and embeds the page that web/ builds (plugin.html, `pnpm --filter @otomancer/web build:plugin-ui`).
if(UNIX AND NOT APPLE)
  find_package(PkgConfig REQUIRED)
  pkg_check_modules(GTK3 REQUIRED gtk+-3.0)
  pkg_check_modules(WEBKIT2 REQUIRED webkit2gtk-4.1)
  pkg_check_modules(X11 REQUIRED x11)
  pkg_check_modules(XI REQUIRED xi)
  # The helper links no WebKitGTK: the webview is a module it loads, so that a machine without the library still gets a window
  # that says what to install (docs/plugin-window.md).
  add_library(otomancer_ui_webview MODULE src/gui/webview.cpp ${UI_ASSETS_CPP})
  add_dependencies(otomancer_ui_webview otomancer_ui_assets)
  target_include_directories(otomancer_ui_webview PRIVATE src/gui)
  target_include_directories(otomancer_ui_webview SYSTEM PRIVATE ${choc_SOURCE_DIR} ${GTK3_INCLUDE_DIRS} ${WEBKIT2_INCLUDE_DIRS})
  target_link_libraries(otomancer_ui_webview PRIVATE ${GTK3_LIBRARIES} ${WEBKIT2_LIBRARIES})
  target_compile_options(otomancer_ui_webview PRIVATE -Wall -Wextra)
  set_target_properties(otomancer_ui_webview PROPERTIES PREFIX "" OUTPUT_NAME "otomancer-ui-webview" LIBRARY_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)

  add_executable(otomancer_ui_helper src/gui/helper.cpp src/gui/keyboard.cpp)
  target_include_directories(otomancer_ui_helper PRIVATE src/gui)
  target_include_directories(otomancer_ui_helper SYSTEM PRIVATE ${GTK3_INCLUDE_DIRS} ${XI_INCLUDE_DIRS})
  target_link_libraries(otomancer_ui_helper PRIVATE ${GTK3_LIBRARIES} ${X11_LIBRARIES} ${XI_LIBRARIES} ${CMAKE_DL_LIBS})
  target_compile_options(otomancer_ui_helper PRIVATE -Wall -Wextra)
  set_target_properties(otomancer_ui_helper PROPERTIES OUTPUT_NAME "otomancer-ui-helper" RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR}/assets)
  add_dependencies(otomancer_ui_helper otomancer_ui_webview)

  # The gui test's own pair (plugin/tests): the same helper beside a webview module compiled with the layout-sampling hook
  # (OTOMANCER_GUI_TEST_HOOK, webview.cpp), in a folder of its own. Only these have the hook: nothing under assets/ does, so nothing
  # that ships does (plugin_no_gui_hook).
  set(GUI_TEST_DIR ${CMAKE_BINARY_DIR}/gui-test)
  add_library(otomancer_ui_webview_gui_test MODULE src/gui/webview.cpp ${UI_ASSETS_CPP})
  add_dependencies(otomancer_ui_webview_gui_test otomancer_ui_assets)
  target_compile_definitions(otomancer_ui_webview_gui_test PRIVATE OTOMANCER_GUI_TEST_HOOK=1)
  target_include_directories(otomancer_ui_webview_gui_test PRIVATE src/gui)
  target_include_directories(otomancer_ui_webview_gui_test SYSTEM PRIVATE ${choc_SOURCE_DIR} ${GTK3_INCLUDE_DIRS} ${WEBKIT2_INCLUDE_DIRS})
  target_link_libraries(otomancer_ui_webview_gui_test PRIVATE ${GTK3_LIBRARIES} ${WEBKIT2_LIBRARIES})
  target_compile_options(otomancer_ui_webview_gui_test PRIVATE -Wall -Wextra)
  set_target_properties(otomancer_ui_webview_gui_test PROPERTIES PREFIX "" OUTPUT_NAME "otomancer-ui-webview" LIBRARY_OUTPUT_DIRECTORY ${GUI_TEST_DIR})
  add_executable(otomancer_ui_helper_gui_test src/gui/helper.cpp src/gui/keyboard.cpp)
  target_include_directories(otomancer_ui_helper_gui_test PRIVATE src/gui)
  target_include_directories(otomancer_ui_helper_gui_test SYSTEM PRIVATE ${GTK3_INCLUDE_DIRS} ${XI_INCLUDE_DIRS})
  target_link_libraries(otomancer_ui_helper_gui_test PRIVATE ${GTK3_LIBRARIES} ${X11_LIBRARIES} ${XI_LIBRARIES} ${CMAKE_DL_LIBS})
  target_compile_options(otomancer_ui_helper_gui_test PRIVATE -Wall -Wextra)
  set_target_properties(otomancer_ui_helper_gui_test PROPERTIES OUTPUT_NAME "otomancer-ui-helper" RUNTIME_OUTPUT_DIRECTORY ${GUI_TEST_DIR})
  add_dependencies(otomancer_ui_helper_gui_test otomancer_ui_webview_gui_test)

  add_dependencies(otomancer_clap otomancer_ui_helper)
  add_dependencies(otomancer_vst3 otomancer_ui_helper)
  # The .vst3 is a bundle: the helper goes next to the module that holds the Plugin (docs/plugin-window.md).
  add_custom_command(TARGET otomancer_vst3 POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E copy_if_different $<TARGET_FILE:otomancer_ui_helper>
            ${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/${CMAKE_SYSTEM_PROCESSOR}-linux/otomancer-ui-helper
    COMMAND ${CMAKE_COMMAND} -E copy_if_different $<TARGET_FILE:otomancer_ui_webview>
            ${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/${CMAKE_SYSTEM_PROCESSOR}-linux/otomancer-ui-webview.so
    VERBATIM)
endif()

# macOS: the window's helper process, `otomancer-ui-helper`, holds the webview and the panel (src/gui/helper_macos.mm). It goes inside both
# bundles, in Contents/Helpers (where a bundle keeps its helper programs, and not among the executables of Contents/MacOS that a host's scanner may look at),
# so that a bundle is all there is to copy; the signing target below seals them
# after that. The gui test's own helper has the test hook (OTOMANCER_GUI_TEST_HOOK), in a folder of its own: nothing that ships has it.
if(APPLE)
  function(otomancer_macos_helper target output_dir hook)
    add_executable(${target} src/gui/helper_macos.mm src/gui/panel_protocol.cpp src/ui_log.cpp)
    target_include_directories(${target} PRIVATE src src/gui)
    target_include_directories(${target} SYSTEM PRIVATE ${choc_SOURCE_DIR})
    target_link_libraries(${target} PRIVATE otomancer_ui_assets_lib "-framework AppKit" "-framework WebKit" "-framework UniformTypeIdentifiers" "-framework Foundation" "-framework CoreGraphics")
    target_compile_options(${target} PRIVATE -fobjc-arc -Wall -Wextra -Wno-deprecated-declarations)
    if(hook)
      target_compile_definitions(${target} PRIVATE OTOMANCER_GUI_TEST_HOOK=1)
    endif()
    set_target_properties(${target} PROPERTIES OUTPUT_NAME "otomancer-ui-helper" RUNTIME_OUTPUT_DIRECTORY ${output_dir})
  endfunction()
  otomancer_macos_helper(otomancer_ui_helper ${CMAKE_BINARY_DIR}/helper OFF)
  otomancer_macos_helper(otomancer_ui_helper_gui_test ${CMAKE_BINARY_DIR}/gui-test ON)
  foreach(format clap vst3)
    add_dependencies(otomancer_${format} otomancer_ui_helper)
    add_custom_command(TARGET otomancer_${format} POST_BUILD
      COMMAND ${CMAKE_COMMAND} -E make_directory $<TARGET_FILE_DIR:otomancer_${format}>/../Helpers
      COMMAND ${CMAKE_COMMAND} -E copy $<TARGET_FILE:otomancer_ui_helper> $<TARGET_FILE_DIR:otomancer_${format}>/../Helpers/otomancer-ui-helper
      VERBATIM)
  endforeach()
endif()

# macOS: both bundles are sealed as a whole, ad hoc, as the very last step of the build (scripts/sign-macos.sh): the linker signs only the
# Mach-O it writes, and a bundle with that alone did not load as a CLAP (#34). Nothing may be added to a bundle after this target: a
# POST_BUILD command of otomancer_clap or otomancer_vst3 runs before it, because it depends on them. `plugin_macos_signature` (tests/) checks it.
if(APPLE)
  add_custom_target(otomancer_sign_macos ALL
    COMMAND bash ${CMAKE_CURRENT_SOURCE_DIR}/../scripts/sign-macos.sh ${CMAKE_BINARY_DIR}/assets/Otomancer.clap ${CMAKE_BINARY_DIR}/assets/Otomancer.vst3
    COMMENT "Signing the macOS bundles (ad hoc, as a whole)"
    VERBATIM)
  add_dependencies(otomancer_sign_macos otomancer_clap otomancer_vst3 otomancer_ui_helper)
endif()

add_subdirectory(tests)
