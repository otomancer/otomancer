// The stub the red test starts from.
#include "webview2_window.h"

namespace otomancer {
std::string webview2RuntimeVersion() { return {}; }
bool webview2RuntimeInstalled() { return false; }
std::unique_ptr<WindowBackend> makeWebView2Window(std::function<bool()>) { return nullptr; }
std::unique_ptr<WindowBackend> makeWindowBackend() { return nullptr; }
bool windowAvailable() { return false; }
}  // namespace otomancer
