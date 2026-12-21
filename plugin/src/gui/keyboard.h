// Who gets the computer keyboard (docs/plugin-window.md, Keyboard). The window is a child of the Plugin host's, and X
// gives a key to the window under the pointer when that window selects it, whatever has the focus above it. So the
// helper's windows select no key events, and keys go on to the Plugin host's windows; while a text field of the page has
// focus, the window selects them again and takes the X focus.
#pragma once
#include <X11/Xlib.h>

namespace otomancer {

class Keyboard {
 public:
  // `plug`: the helper's top window, a child of `parent` (the Plugin host's).
  void attach(Display* display, Window plug, Window parent);
  // Takes the keyboard for a text field, or gives it back to whoever had it. Taking it again is harmless.
  void setTyping(bool typing);
  // Called regularly: GTK and WebKit select keys on windows they make later. While a field is focused it also lets the
  // keyboard go if the Plugin host took the focus back, or the player clicked outside the window (which need not move
  // the focus); the next click in the field asks for it again.
  void refresh();

 private:
  void leave(Window window);  // no key events for this window and its children
  void take();                // key events for the plug
  bool clickedOutside();      // a button went down outside the window since the last call

  Display* display_ = nullptr;
  Display* clicks_ = nullptr;  // a connection of its own: its selection on the root window replaces none of GTK's
  Window plug_ = 0, parent_ = 0, previous_ = 0;
  bool hasXInput_ = false;
  bool typing_ = false;
};

}  // namespace otomancer
