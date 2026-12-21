#include "keyboard.h"

#include <X11/extensions/XInput2.h>
#include <gdk/gdk.h>
#include <gdk/gdkx.h>

#include <initializer_list>

namespace otomancer {

namespace {
constexpr long kKeyMasks = KeyPressMask | KeyReleaseMask;

// Windows come and go under us (WebKit's, the Plugin host's): X errors about them are not fatal.
struct IgnoreXErrors {
  IgnoreXErrors() { gdk_x11_display_error_trap_push(gdk_display_get_default()); }
  ~IgnoreXErrors() { gdk_x11_display_error_trap_pop_ignored(gdk_display_get_default()); }
};

// GTK selects its keys through XInput 2 as well as (or instead of) the core protocol: change both.
void selectKeys(Display* display, Window window, bool on) {
  XWindowAttributes attributes;
  if (!XGetWindowAttributes(display, window, &attributes)) return;
  const long mask = on ? attributes.your_event_mask | kKeyMasks : attributes.your_event_mask & ~kKeyMasks;
  if (mask != attributes.your_event_mask) XSelectInput(display, window, mask);
}

void selectXiKeys(Display* display, Window window, int device) {
  unsigned char bits[XIMaskLen(XI_LASTEVENT)] = {};
  XISetMask(bits, XI_KeyPress);
  XISetMask(bits, XI_KeyRelease);
  int count = 0;
  XIEventMask* selected = XIGetSelectedEvents(display, window, &count);
  // Keep what is already selected for the device.
  for (int i = 0; i < count; ++i)
    if (selected[i].deviceid == device)
      for (int b = 0; b < selected[i].mask_len && b < static_cast<int>(sizeof bits); ++b) bits[b] |= selected[i].mask[b];
  XIEventMask mask = {device, static_cast<int>(sizeof bits), bits};
  XISelectEvents(display, window, &mask, 1);
  if (selected) XFree(selected);
}

void dropXiKeys(Display* display, Window window) {
  int count = 0;
  XIEventMask* selected = XIGetSelectedEvents(display, window, &count);
  for (int i = 0; i < count; ++i) {
    XIEventMask& m = selected[i];
    bool had = false;
    for (int event : {XI_KeyPress, XI_KeyRelease})
      if (event >> 3 < m.mask_len && XIMaskIsSet(m.mask, event)) {
        XIClearMask(m.mask, event);
        had = true;
      }
    if (had) XISelectEvents(display, window, &m, 1);
  }
  if (selected) XFree(selected);
}
}  // namespace

void Keyboard::attach(Display* display, Window plug, Window parent) {
  display_ = display;
  plug_ = plug;
  parent_ = parent;
  int opcode = 0, event = 0, error = 0;
  hasXInput_ = XQueryExtension(display, "XInputExtension", &opcode, &event, &error);
  // Raw button presses reach every client that asks on the root window, wherever the pointer is (XInput 2.2).
  if (hasXInput_ && (clicks_ = XOpenDisplay(DisplayString(display)))) {
    int major = 2, minor = 2;
    unsigned char bits[XIMaskLen(XI_LASTEVENT)] = {};
    XISetMask(bits, XI_RawButtonPress);
    XIEventMask mask = {XIAllMasterDevices, static_cast<int>(sizeof bits), bits};
    if (XIQueryVersion(clicks_, &major, &minor) == Success) XISelectEvents(clicks_, DefaultRootWindow(clicks_), &mask, 1);
    XFlush(clicks_);
  }
  refresh();
}

void Keyboard::leave(Window window) {
  if (window != plug_ || !typing_) {
    selectKeys(display_, window, false);
    if (hasXInput_) dropXiKeys(display_, window);
  }
  Window root = 0, above = 0;
  Window* children = nullptr;
  unsigned count = 0;
  if (!XQueryTree(display_, window, &root, &above, &children, &count)) return;
  for (unsigned i = 0; i < count; ++i) leave(children[i]);
  if (children) XFree(children);
}

void Keyboard::take() {
  selectKeys(display_, plug_, true);
  if (hasXInput_) selectXiKeys(display_, plug_, XIAllMasterDevices);
}

bool Keyboard::clickedOutside() {
  bool pressed = false;
  while (clicks_ && XPending(clicks_)) {
    XEvent event;
    XNextEvent(clicks_, &event);
    pressed = pressed || event.type == GenericEvent;
  }
  if (!pressed) return false;
  Window root = 0, child = 0;
  int rootX = 0, rootY = 0, x = 0, y = 0;
  unsigned buttons = 0;
  XWindowAttributes plug;
  if (!XQueryPointer(display_, plug_, &root, &child, &rootX, &rootY, &x, &y, &buttons) || !XGetWindowAttributes(display_, plug_, &plug)) return false;
  return x < 0 || y < 0 || x >= plug.width || y >= plug.height;
}

void Keyboard::setTyping(bool typing) {
  if (!display_) return;
  IgnoreXErrors ignore;
  Window focus = 0;
  int revert = 0;
  XGetInputFocus(display_, &focus, &revert);
  if (typing) {
    if (focus != plug_) previous_ = focus;
    typing_ = true;
    take();
    XSetInputFocus(display_, plug_, RevertToParent, CurrentTime);
  } else {
    typing_ = false;
    leave(plug_);
    if (focus == plug_) {
      // The window that had the focus may be gone or hidden by now, and X would then leave it here.
      XWindowAttributes had;
      const bool there = previous_ == PointerRoot || (previous_ != None && XGetWindowAttributes(display_, previous_, &had) && had.map_state == IsViewable);
      XSetInputFocus(display_, there ? previous_ : parent_, RevertToParent, CurrentTime);
    }
  }
  XSync(display_, False);
}

void Keyboard::refresh() {
  if (!display_) return;
  IgnoreXErrors ignore;
  if (clickedOutside() && typing_) setTyping(false);
  if (typing_) {
    Window focus = 0;
    int revert = 0;
    XGetInputFocus(display_, &focus, &revert);
    if (focus != plug_) typing_ = false;
  }
  leave(plug_);
}

}  // namespace otomancer
