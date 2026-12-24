// A platform with no window yet: the Plugin loads and plays, and does not offer the CLAP gui extension (docs/plugin-window.md, Platforms).
#include "window_backend.h"

namespace otomancer {
std::unique_ptr<WindowBackend> makeWindowBackend() { return nullptr; }
bool windowAvailable() { return false; }
}  // namespace otomancer
