// The window's size, remembered per machine (docs/plugin-window.md, Size): a small JSON file in the per-user folder that the
// Plugin's settings live in (ADR 0004), never in a project's state.
#pragma once
#include <cstdint>

namespace otomancer {

struct WindowSize {
  uint32_t width, height;
};

// The narrowest layout the UI supports: nothing is cut off or overlaps (web/e2e/plugin.spec.ts holds the page to it).
constexpr WindowSize kMinimumWindowSize = {800, 480};
constexpr WindowSize kDefaultWindowSize = {960, 600};

// Never below the minimum (in CSS pixels: a display scale of 1).
WindowSize atLeastMinimum(WindowSize size);

// The window's size is in the pixels of the platform's window API: physical ones on Windows and X11 (clap/ext/gui.h). The page's layout
// is in CSS pixels, which are `scale` physical pixels each on a display scaled above 100 % (1.5 at 150 %). The size is remembered, and
// the minimum is kept, in CSS pixels, so that a window that was 1000 x 600 is that at any scale.
double sanitizedScale(double scale);  // 1 to 8; anything else (0, NaN, a negative) is 1
WindowSize toPhysical(WindowSize css, double scale);
WindowSize toCss(WindowSize physical, double scale);
// The narrowest window, in physical pixels, that does not cut the layout off: never a pixel short.
WindowSize minimumAt(double scale);

// The last size saved on this machine, or the default where there is none or the file is damaged.
WindowSize loadWindowSize();
// A failure to write is ignored: the window then opens at the size saved before.
void saveWindowSize(WindowSize size);

}  // namespace otomancer
