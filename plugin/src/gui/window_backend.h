// The seam between what every platform's window shares and what only one platform does (docs/plugin-window.md, Platforms).
//
// Shared (gui.cpp, window_size.cpp, ui_bridge.cpp): the CLAP gui and timer extensions, the timer's tick, the lines between the page and the
// instance, the window's remembered size and its minimum, and the window's life as the instance sees it (`UiBridge::closed`).
// Per platform (a WindowBackend): where the webview lives and how its lines travel. On Linux it is a helper process that holds GTK and
// WebKitGTK, reached over a socket (helper_process_window.cpp). Windows is a webview in the host's process (ADR 0006, #31), which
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
  // The display the window is on has another scale now (it was dragged to another monitor, or the player changed the setting).
  virtual void scaled(double /*scale*/) {}
  // The backend started its helper again (a window that stayed grey): the page is a new one, and will say `hello` and be given the state.
  virtual void restarted() {}
};

// What a pump found.
enum class WindowStatus {
  Open,         // the window is there, and the channel to it works (or broke during this very pump: the next one finds out)
  Unreachable,  // the channel is closed (it broke, or it grew past its limit) but the window may still be there: nothing can be sent or
                // read; the instance is not told yet, as closing a window that is still there means waiting for it
  Gone,         // the window ended on its own (its helper died): the instance is told at once
};

// One per instance's window, on the main thread only. Created idle; `attach` opens the window under the host's parent.
class WindowBackend {
 public:
  virtual ~WindowBackend() = default;

  // The CLAP window API this backend parents under (CLAP_WINDOW_API_X11, ...).
  virtual const char* api() const = 0;
  // Device pixels per CSS pixel of the display the window is on (1.5 at 150 %); 1 where the platform's window sizes are not in device pixels
  // or the platform does not scale. Asked before the window exists (the host's parent is not known yet: the system's scale) and again by
  // `pump` through `WindowEvents::scaled` when it changes.
  virtual double scale() const { return 1.0; }
  // Opens the window, at `size`, in `parent`. Replaces a window it already has. False if it could not.
  virtual bool attach(const clap_window* parent, WindowSize size) = 0;
  // Closes the window. Harmless when there is none.
  virtual void detach() = 0;
  virtual bool show() = 0;
  virtual bool hide() = 0;
  virtual bool setSize(WindowSize size) = 0;
  // One line for the page, kept until `flush`.
  virtual void toPage(std::string_view line) = 0;
  // Once per tick, after the lines of that tick: sends what is kept, and judges what the window has not taken yet.
  virtual void flush() = 0;
  // Every tick, and once more before `detach` (a size reported since the last tick). Delivers what the page said to `events`, even if the
  // window has gone since: its last words are not lost.
  virtual WindowStatus pump(WindowEvents& events) = 0;
};

// The platform's backend, or nullptr where the platform has no window yet (macOS until its window exists).
std::unique_ptr<WindowBackend> makeWindowBackend();
// Whether makeWindowBackend can ever return one: decides whether the Plugin offers the gui extension.
bool windowAvailable();

}  // namespace otomancer
