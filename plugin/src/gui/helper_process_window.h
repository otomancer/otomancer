// Linux (X11): the window is a helper process that holds GTK and WebKitGTK, so that the Plugin links neither (ADR 0006,
// docs/plugin-window.md). Lines travel over a socket pair, one per line; "size W H" and "show"/"hide" are the helper's own.
#pragma once
#include <string>

namespace otomancer {

// The helper process is the executable `otomancer-ui-helper` next to the module that holds this code, unless
// OTOMANCER_UI_HELPER names another (tests).
std::string helperPath();

}  // namespace otomancer
