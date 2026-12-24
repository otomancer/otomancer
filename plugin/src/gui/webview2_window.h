// Windows: the window is a WebView2 webview in the Plugin host's own process, a child of the host's window (ADR 0006, spike #29;
// docs/plugin-window.md). Only built on Windows.
#pragma once
#include <functional>
#include <memory>
#include <string>

#include "window_backend.h"

namespace otomancer {

// The installed WebView2 runtime's version (from the registry, where Microsoft documents it), or "" when none is installed.
std::string webview2RuntimeVersion();
// A runtime is installed, or the player pointed WEBVIEW2_BROWSER_EXECUTABLE_FOLDER at one (a fixed-version runtime).
bool webview2RuntimeInstalled();

// The backend, with the question "is a runtime installed" given by the caller (tests). Without one, `attach` fails at once and nothing
// is created: the Plugin and its host go on.
// A page that has not started `notReadyAfterMs` after `attach` makes `pump` say the window is unreachable (a runtime that cannot start).
std::unique_ptr<WindowBackend> makeWebView2Window(std::function<bool()> runtimeInstalled, unsigned notReadyAfterMs = 30000);

}  // namespace otomancer
