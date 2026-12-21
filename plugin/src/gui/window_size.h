// The window's size, remembered per machine (docs/plugin-window.md, Size): a small JSON file in the per-user folder that the
// Plugin's settings live in (ADR 0004), never in a project's state. Linux only, as the window is.
#pragma once
#include <cstdint>

namespace otomancer {

struct WindowSize {
  uint32_t width, height;
};

// The narrowest layout the UI supports: nothing is cut off or overlaps (web/e2e/plugin.spec.ts holds the page to it).
constexpr WindowSize kMinimumWindowSize = {800, 480};
constexpr WindowSize kDefaultWindowSize = {960, 600};

// Never below the minimum.
WindowSize atLeastMinimum(WindowSize size);

// The last size saved on this machine, or the default where there is none or the file is damaged.
WindowSize loadWindowSize();
// A failure to write is ignored: the window then opens at the size saved before.
void saveWindowSize(WindowSize size);

}  // namespace otomancer
