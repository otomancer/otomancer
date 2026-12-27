set(CORE_TESTS ${CMAKE_CURRENT_SOURCE_DIR}/../../core/tests)

# The Plugin through its CLAP entry points, with a test host in the same process.
add_executable(plugin_test plugin_test.cpp)
target_include_directories(plugin_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_test COMMAND plugin_test)

# The window's side of the instance: the messages of the UI bridge, through the CLAP entry points, with no window.
add_executable(plugin_window_test window_test.cpp)
target_include_directories(plugin_window_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_window_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_window_test COMMAND plugin_window_test)

# The diagnostic log of the window (ui.log): its lines, its bound, and what the CLAP entry points write into it.
add_executable(plugin_ui_log_test ui_log_test.cpp)
target_include_directories(plugin_ui_log_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_ui_log_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_ui_log_test COMMAND plugin_ui_log_test)

# What every platform's window shares: the controller between the CLAP extensions, the bridge and a platform's backend (a fake here).
add_executable(plugin_window_controller_test window_controller_test.cpp)
target_include_directories(plugin_window_controller_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_window_controller_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_window_controller_test COMMAND plugin_window_controller_test)

# The macOS window's pure decisions (the panel's frame lines, when it is hidden, when it is put back above the host's window): every OS.
add_executable(plugin_panel_protocol_test panel_protocol_test.cpp)
target_include_directories(plugin_panel_protocol_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_panel_protocol_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_panel_protocol_test COMMAND plugin_panel_protocol_test)

# The channel to a window's helper process, on the two platforms whose window is one, against stand-in helpers.
if(UNIX)
  add_executable(plugin_helper_channel_test helper_channel_test.cpp)
  target_include_directories(plugin_helper_channel_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_helper_channel_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_helper_channel_test COMMAND plugin_helper_channel_test)
  set_tests_properties(plugin_helper_channel_test PROPERTIES TIMEOUT 60)
endif()

# Linux's backend of that seam against stand-in helpers (shell scripts): the end of the helper, a broken channel, the output limit.
if(UNIX AND NOT APPLE)
  add_executable(plugin_helper_process_window_test helper_process_window_test.cpp)
  target_include_directories(plugin_helper_process_window_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_helper_process_window_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_helper_process_window_test COMMAND plugin_helper_process_window_test)
  set_tests_properties(plugin_helper_process_window_test PROPERTIES TIMEOUT 60)
endif()

# Windows' backend of that seam for real: a WebView2 webview in this process under a window of the test's own. Skipped (77) where there is
# no WebView2 runtime; CI sets OTOMANCER_REQUIRE_WEBVIEW2, so there the test cannot pass by not running.
if(WIN32)
  add_executable(plugin_webview2_window_test webview2_window_test.cpp)
  target_include_directories(plugin_webview2_window_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_webview2_window_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_webview2_window_test COMMAND plugin_webview2_window_test)
  set_tests_properties(plugin_webview2_window_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 600 ENVIRONMENT "OTOMANCER_KEYCHAIN=off")

  # A Reference image in that window (ticket #37): the real WebView2, driven by node over its DevTools port (webview2_image_driver.mjs).
  add_executable(plugin_webview2_image_test webview2_image_test.cpp)
  target_include_directories(plugin_webview2_image_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_webview2_image_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_webview2_image_test COMMAND plugin_webview2_image_test)
  set_tests_properties(plugin_webview2_image_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 600)
endif()

# macOS: the window for real, in a Plugin host in this process (an NSWindow of the test's own) with the helper's panel over it; the helper is
# the test build's, which has the hook that tells what the panel and the page are. Skipped (77) only where there is no window server and
# OTOMANCER_REQUIRE_MACOS_WINDOW is not set: CI sets it, so there it cannot pass by not running.
if(APPLE)
  add_executable(plugin_macos_window_test macos_window_test.mm)
  target_include_directories(plugin_macos_window_test PRIVATE ${CORE_TESTS})
  target_compile_options(plugin_macos_window_test PRIVATE -fobjc-arc -Wno-deprecated-declarations -Wno-pedantic)
  target_link_libraries(plugin_macos_window_test PRIVATE otomancer_plugin_impl "-framework Cocoa")
  add_dependencies(plugin_macos_window_test otomancer_ui_helper_gui_test)
  add_test(NAME plugin_macos_window_test COMMAND plugin_macos_window_test)
  set_tests_properties(plugin_macos_window_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 600
    ENVIRONMENT "OTOMANCER_UI_HELPER=$<TARGET_FILE:otomancer_ui_helper_gui_test>;OTOMANCER_KEYCHAIN=off")
  # The Plugin's own timer (for a host with no timer support) through its seam, on the main run loop: no window server needed.
  add_executable(plugin_macos_main_thread_timer_test macos_main_thread_timer_test.cpp)
  target_include_directories(plugin_macos_main_thread_timer_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_macos_main_thread_timer_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_macos_main_thread_timer_test COMMAND plugin_macos_main_thread_timer_test)
  set_tests_properties(plugin_macos_main_thread_timer_test PROPERTIES TIMEOUT 120)
  # A Reference image in that window (ticket #39): the same helper and host, a stand-in provider on loopback, the helper's file dialog and Cmd+V.
  add_executable(plugin_macos_image_test macos_image_test.mm)
  target_include_directories(plugin_macos_image_test PRIVATE ${CORE_TESTS})
  target_compile_options(plugin_macos_image_test PRIVATE -fobjc-arc -Wno-deprecated-declarations -Wno-pedantic)
  target_link_libraries(plugin_macos_image_test PRIVATE otomancer_plugin_impl "-framework Cocoa")
  add_dependencies(plugin_macos_image_test otomancer_ui_helper_gui_test)
  add_test(NAME plugin_macos_image_test COMMAND plugin_macos_image_test)
  set_tests_properties(plugin_macos_image_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 900
    ENVIRONMENT "OTOMANCER_UI_HELPER=$<TARGET_FILE:otomancer_ui_helper_gui_test>;OTOMANCER_KEYCHAIN=off")
  # What ships has no hook (the test build's helper is the control of the search), and the Plugin itself links no WebKit: only the helper does.
  add_test(NAME plugin_no_gui_hook COMMAND ${CMAKE_COMMAND}
    "-DSHIPPED=${CMAKE_BINARY_DIR}/assets/Otomancer.clap/Contents/MacOS/Otomancer;${CMAKE_BINARY_DIR}/assets/Otomancer.clap/Contents/Helpers/otomancer-ui-helper;${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/MacOS/Otomancer;${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/Helpers/otomancer-ui-helper;$<TARGET_FILE:otomancer_ui_helper>"
    "-DHOOKED=$<TARGET_FILE:otomancer_ui_helper_gui_test>" -P ${CMAKE_CURRENT_SOURCE_DIR}/no_gui_hook.cmake)
  foreach(bundle "Otomancer.clap" "Otomancer.vst3")
    add_test(NAME plugin_no_webkit_${bundle} COMMAND otool -L ${CMAKE_BINARY_DIR}/assets/${bundle}/Contents/MacOS/Otomancer)
    set_tests_properties(plugin_no_webkit_${bundle} PROPERTIES FAIL_REGULAR_EXPRESSION "WebKit")
  endforeach()
endif()

# The Library on disk: plain files in a folder shared by every instance (ADR 0004), with no window.
add_executable(plugin_library_test library_test.cpp)
target_include_directories(plugin_library_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_library_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_library_test COMMAND plugin_library_test)

# Parity render: the Plugin against the core's own render, on the Patch blobs scripts/check-plugin-parity.ts hands it.
add_executable(plugin_parity ../tools/parity.cpp)
target_include_directories(plugin_parity PRIVATE ${CMAKE_CURRENT_SOURCE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/../../core/tools/render)
target_link_libraries(plugin_parity PRIVATE otomancer_plugin_impl)

# The VST3 class UID, pinned as a literal (ADR 0006). Linux only for now: it loads the .vst3 as a host does.
if(UNIX AND NOT APPLE)
  add_executable(plugin_vst3_identity_test vst3_identity_test.cpp)
  target_include_directories(plugin_vst3_identity_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_vst3_identity_test PRIVATE ${CMAKE_DL_LIBS} base-sdk-vst3)
  add_dependencies(plugin_vst3_identity_test otomancer_vst3)
  add_test(NAME plugin_vst3_identity COMMAND plugin_vst3_identity_test
           ${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/${CMAKE_SYSTEM_PROCESSOR}-linux/Otomancer.so)
endif()

# The window for real, on a virtual X display (docs/plugin-window.md). Skipped (77) where there is no Xvfb and no display for Xephyr.
if(UNIX AND NOT APPLE)
  add_executable(plugin_gui_test gui_test.cpp)
  pkg_check_modules(XTST REQUIRED xtst)
  target_include_directories(plugin_gui_test PRIVATE ${CORE_TESTS} ${X11_INCLUDE_DIRS} ${XTST_INCLUDE_DIRS})
  target_link_libraries(plugin_gui_test PRIVATE otomancer_plugin_impl ${X11_LIBRARIES} ${XTST_LIBRARIES})
  # A helper beside a webview module that has the layout-sampling hook (otomancer_ui_helper_gui_test, plugin/CMakeLists.txt): the
  # shipped ones have none.
  add_dependencies(plugin_gui_test otomancer_ui_helper_gui_test)
  add_test(NAME plugin_gui_test COMMAND plugin_gui_test)
  set_tests_properties(plugin_gui_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 240
    ENVIRONMENT "OTOMANCER_UI_HELPER=$<TARGET_FILE:otomancer_ui_helper_gui_test>;OTOMANCER_KEYCHAIN=off")
  # Generation in that window against a stand-in endpoint on 127.0.0.1 (the same helper, the same virtual display).
  add_executable(plugin_gui_generation_test gui_generation_test.cpp)
  target_include_directories(plugin_gui_generation_test PRIVATE ${CORE_TESTS} ${X11_INCLUDE_DIRS} ${XTST_INCLUDE_DIRS})
  target_link_libraries(plugin_gui_generation_test PRIVATE otomancer_plugin_impl ${X11_LIBRARIES} ${XTST_LIBRARIES})
  add_dependencies(plugin_gui_generation_test otomancer_ui_helper_gui_test)
  add_test(NAME plugin_gui_generation_test COMMAND plugin_gui_generation_test)
  set_tests_properties(plugin_gui_generation_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 600
    ENVIRONMENT "OTOMANCER_UI_HELPER=$<TARGET_FILE:otomancer_ui_helper_gui_test>;OTOMANCER_KEYCHAIN=off")
  # What ships (the .clap's neighbours and the .vst3 bundle's) has no hook; the test build's module is the control of the search.
  add_test(NAME plugin_no_gui_hook COMMAND ${CMAKE_COMMAND}
    "-DSHIPPED=${CMAKE_BINARY_DIR}/assets/Otomancer.clap;$<TARGET_FILE:otomancer_ui_webview>;$<TARGET_FILE:otomancer_ui_helper>;$<TARGET_FILE:otomancer_vst3>;${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/${CMAKE_SYSTEM_PROCESSOR}-linux/otomancer-ui-webview.so;${CMAKE_BINARY_DIR}/assets/Otomancer.vst3/Contents/${CMAKE_SYSTEM_PROCESSOR}-linux/otomancer-ui-helper"
    "-DHOOKED=$<TARGET_FILE:otomancer_ui_webview_gui_test>" -P ${CMAKE_CURRENT_SOURCE_DIR}/no_gui_hook.cmake)
endif()

# Without libwebkit2gtk the Plugin must still load and its window still start: neither the Plugin nor the helper links it
# (docs/plugin-window.md); only the webview module does.
if(UNIX AND NOT APPLE)
  find_program(READELF_EXECUTABLE readelf)
  if(READELF_EXECUTABLE)
    foreach(target otomancer_clap otomancer_vst3 otomancer_ui_helper)
      add_test(NAME plugin_no_webkit_${target} COMMAND ${READELF_EXECUTABLE} -d $<TARGET_FILE:${target}>)
      set_tests_properties(plugin_no_webkit_${target} PROPERTIES FAIL_REGULAR_EXPRESSION "webkit|javascriptcore")
    endforeach()
  endif()
endif()

# macOS: the bundles are sealed as a whole (`codesign --verify --deep --strict`), and the check can tell a sealed bundle from one that is not.
if(APPLE)
  add_test(NAME plugin_macos_signature COMMAND bash ${CMAKE_CURRENT_SOURCE_DIR}/../../scripts/check-macos-signature.sh ${CMAKE_BINARY_DIR}/assets)
  set_tests_properties(plugin_macos_signature PROPERTIES TIMEOUT 120)
endif()

# Where the provider keys live: a keychain (a fake here) or a file only the user can read, with no window and no real keychain.
add_executable(plugin_key_vault_test key_vault_test.cpp)
target_include_directories(plugin_key_vault_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_key_vault_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_key_vault_test COMMAND plugin_key_vault_test)
set_tests_properties(plugin_key_vault_test PROPERTIES ENVIRONMENT "OTOMANCER_KEYCHAIN=off")

# macOS: the real login Keychain, and other identities (ad hoc copies of the test) reading what this one saved. Runs only where asked (CI sets
# OTOMANCER_REQUIRE_REAL_KEYCHAIN, and there it fails instead of skipping); a service name of its own, removed at the end.
if(APPLE)
  add_executable(plugin_macos_keychain_test macos_keychain_test.cpp)
  target_include_directories(plugin_macos_keychain_test PRIVATE ${CORE_TESTS})
  target_link_libraries(plugin_macos_keychain_test PRIVATE otomancer_plugin_impl)
  add_test(NAME plugin_macos_keychain_test COMMAND plugin_macos_keychain_test)
  set_tests_properties(plugin_macos_keychain_test PROPERTIES SKIP_RETURN_CODE 77 TIMEOUT 300 ENVIRONMENT "OTOMANCER_KEYCHAIN=real")
endif()

# The keys object over a store of small blobs (Windows' Credential Manager), with a store in memory: every platform.
add_executable(plugin_key_chunks_test key_chunks_test.cpp)
target_include_directories(plugin_key_chunks_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_key_chunks_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_key_chunks_test COMMAND plugin_key_chunks_test)

# The Library folder watched for another instance's changes, on every platform (inotify, Windows' change notification, snapshots).
add_executable(plugin_library_watch_test library_watch_test.cpp)
target_include_directories(plugin_library_watch_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_library_watch_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_library_watch_test COMMAND plugin_library_watch_test)

# No test reaches the player's own keychain (libsecret, Credential Manager), whatever it opens: every test not already so set runs with
# OTOMANCER_KEYCHAIN=off. plugin_key_vault_test's real Credential Manager part sets its own, under a name of its own, and deletes it.
# Deferred to the end of this directory, so that a test declared after this point is covered too.
function(otomancer_keychain_off_for_all_tests)
  get_property(all_tests DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR} PROPERTY TESTS)
  foreach(t ${all_tests})
    get_test_property(${t} ENVIRONMENT t_env)
    if(NOT t_env MATCHES "OTOMANCER_KEYCHAIN=")
      set_property(TEST ${t} APPEND PROPERTY ENVIRONMENT "OTOMANCER_KEYCHAIN=off")
    endif()
    # On macOS the Plugin's log has a default place in the user's ~/Library/Logs: no test writes there, each is given a folder of the build's.
    if(APPLE AND NOT t_env MATCHES "OTOMANCER_LOG_DIR=")
      set_property(TEST ${t} APPEND PROPERTY ENVIRONMENT "OTOMANCER_LOG_DIR=${CMAKE_CURRENT_BINARY_DIR}/ui-log")
    endif()
  endforeach()
endfunction()
cmake_language(DEFER DIRECTORY ${CMAKE_CURRENT_SOURCE_DIR} CALL otomancer_keychain_off_for_all_tests)
