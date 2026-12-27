# The shipped webview module and helper must not carry the layout-sampling hook of the gui test (docs/plugin-window.md, "What is verified, and how").
# usage: cmake -DSHIPPED="<file>;<file>" -DHOOKED=<a test-build module that must carry it> -P no_gui_hook.cmake
# The hooked module is the control: if the search finds nothing there, the search itself is broken and the check says so.
function(count_hook file out)
  file(STRINGS "${file}" found REGEX "OTOMANCER_GUI_TEST|dialog-give|dialog-cancel|dialog-orphan|test: click" LIMIT_COUNT 1)
  list(LENGTH found n)
  set(${out} ${n} PARENT_SCOPE)
endfunction()

count_hook("${HOOKED}" control)
if(control EQUAL 0)
  message(FATAL_ERROR "no_gui_hook: ${HOOKED} (the test build) has none of the hook's strings (OTOMANCER_GUI_TEST, dialog-give, ...) either: the search cannot see it")
endif()
foreach(file IN LISTS SHIPPED)
  if(NOT EXISTS "${file}")
    message(FATAL_ERROR "no_gui_hook: ${file} does not exist")
  endif()
  count_hook("${file}" n)
  if(NOT n EQUAL 0)
    message(FATAL_ERROR "no_gui_hook: ${file} carries a string of the gui test's hook (OTOMANCER_GUI_TEST, dialog-give, dialog-cancel, dialog-orphan, test: click)")
  endif()
endforeach()
