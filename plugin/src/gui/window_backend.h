// The seam between what every platform's window shares and what only one platform does (docs/plugin-window.md, Platforms).
//
// Shared (gui.cpp, window_size.cpp, ui_bridge.cpp): the CLAP gui and timer extensions, the timer's tick, the lines between the page and the
// instance, the window's remembered size and its minimum, and the window's life as the instance sees it (`UiBridge::closed`).
// Per platform (a WindowBackend): where the webview lives and how its lines travel. On Linux it is a helper process that holds GTK and
// WebKitGTK, reached over a socket (helper_process_window.cpp). Windows will be a webview in the host's process (ADR 0006, #31), which
// has no child and no socket: that is why nothing here speaks of either.
#pragma once
#include <clap/clap.h>

#include <memory>
#include <string_view>

#include "window_size.h"

namespace otomancer {

// What a backend hands to the shared part while it is pumped.
class WindowEvents {
 public:
  virtual ~WindowEvents() = default;
  // One line the page wrote for the instance.
  virtual void fromPage(std::string_view line) = 0;
  // The window the Plugin host made changed size by itself, which some hosts (Bitwig) do without calling set_size.
  virtual void resized(WindowSize size) = 0;
};

// One per instance's window, on the main thread only. Created idle; `attach` opens the window under the host's parent.
class WindowBackend {
 public:
  virtual ~WindowBackend() = default;

  // The CLAP window API this backend parents under (CLAP_WINDOW_API_X11, ...).
  virtual const char* api() const = 0;
  // Opens the window, at `size`, in `parent`. Replaces a window it already has. False if it could not.
  virtual bool attach(const clap_window* parent, WindowSize size) = 0;
  // Closes the window. Harmless when there is none.
  virtual void detach() = 0;
  virtual bool show() = 0;
  virtual bool hide() = 0;
  virtual bool setSize(WindowSize size) = 0;
  // One line for the page.
  virtual void toPage(std::string_view line) = 0;
  // Every tick, and once more before `detach` (a size reported since the last tick). Delivers what the page said to `events`.
  // False when the window is gone on its own (its helper died, its channel broke): the shared part then lets the instance know.
  virtual bool pump(WindowEvents& events) = 0;
};

// The platform's backend, or nullptr where the platform has no window yet (macOS and Windows until their windows exist).
std::unique_ptr<WindowBackend> makeWindowBackend();
// Whether makeWindowBackend can ever return one: decides whether the Plugin offers the gui extension.
bool windowAvailable();

}  // namespace otomancer
