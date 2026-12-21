set(CORE_TESTS ${CMAKE_CURRENT_SOURCE_DIR}/../../core/tests)

# The Plugin through its CLAP entry points, with a test host in the same process.
add_executable(plugin_test plugin_test.cpp)
target_include_directories(plugin_test PRIVATE ${CORE_TESTS})
target_link_libraries(plugin_test PRIVATE otomancer_plugin_impl)
add_test(NAME plugin_test COMMAND plugin_test)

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
