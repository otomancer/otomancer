// Helpers shared by the Plugin window's tests on a virtual X display (gui_test.cpp, gui_generation_test.cpp): the X server, pixels,
// the page's own account of where its controls are, and pointer, key and audio drivers. Include once per executable.
#pragma once
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include "check.h"
#include "choc/text/choc_JSON.h"
#include "factory_presets.h"
#include "test_host.h"
// Last: Xlib defines macros (None, Status, Bool) that the Patch schema uses as names.
#include <X11/Xlib.h>
#include <X11/Xutil.h>
#include <X11/XKBlib.h>
#include <X11/Xatom.h>
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

extern char** environ;
using testhost::Host;
using Clock = std::chrono::steady_clock;

namespace gui {

constexpr int kSkip = 77;
constexpr unsigned kWidth = 1100, kHeight = 1000;

inline bool onPath(const char* name) {
  const char* path = std::getenv("PATH");
  std::string dirs = path ? path : "";
  size_t start = 0;
  while (start <= dirs.size()) {
    size_t end = dirs.find(':', start);
    if (end == std::string::npos) end = dirs.size();
    const std::string candidate = dirs.substr(start, end - start) + "/" + name;
    if (access(candidate.c_str(), X_OK) == 0) return true;
    start = end + 1;
  }
  return false;
}

// A virtual X display: Xvfb if there is one, else a nested Xephyr on the display the developer has. Returns its name (":N") or "".
struct XServer {
  pid_t pid = -1;
  std::string display;
  bool start() {
    const bool xvfb = onPath("Xvfb");
    if (!xvfb && !(onPath("Xephyr") && std::getenv("DISPLAY"))) return false;
    int fds[2];
    if (pipe(fds) != 0) return false;
    char fd[16], size[32];
    std::snprintf(fd, sizeof fd, "%d", fds[1]);
    std::snprintf(size, sizeof size, "%ux%u%s", kWidth, kHeight, xvfb ? "x24" : "");
    std::vector<char*> argv;
    const char* args[] = {xvfb ? "Xvfb" : "Xephyr", "-displayfd", fd, "-screen", xvfb ? "0" : "", size, "-ac", "-nolisten", "tcp", nullptr};
    // Xephyr takes the size as the argument of -screen; Xvfb as "-screen 0 WxHxD"
    argv.push_back(const_cast<char*>(args[0]));
    argv.push_back(const_cast<char*>(args[1]));
    argv.push_back(const_cast<char*>(args[2]));
    argv.push_back(const_cast<char*>(args[3]));
    if (xvfb) argv.push_back(const_cast<char*>(args[4]));
    argv.push_back(const_cast<char*>(args[5]));
    for (int i = 6; args[i]; ++i) argv.push_back(const_cast<char*>(args[i]));
    argv.push_back(nullptr);
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_addopen(&actions, 2, "/dev/null", O_WRONLY, 0);  // the keymap compiler's warnings
    const int rc = posix_spawnp(&pid, argv[0], &actions, nullptr, argv.data(), environ);
    posix_spawn_file_actions_destroy(&actions);
    if (rc != 0) return false;
    close(fds[1]);
    char buf[32] = {};
    ssize_t got = 0;
    const auto until = Clock::now() + std::chrono::seconds(15);
    while (Clock::now() < until && got < static_cast<ssize_t>(sizeof buf) - 1) {
      const ssize_t n = read(fds[0], buf + got, 1);
      if (n <= 0) break;
      if (buf[got] == '\n') break;
      ++got;
    }
    close(fds[0]);
    if (got == 0) return false;
    display = ":" + std::string(buf, static_cast<size_t>(got));
    return true;
  }
  ~XServer() {
    if (pid > 0) {
      kill(pid, SIGTERM);
      waitpid(pid, nullptr, 0);
    }
  }
};

// Everything the helper and its webview could reach of the developer's own: home, XDG folders (WebKitGTK keeps storage, cache and
// cookies there), the session bus (so no keyring, no portal, no autolaunched daemon), the settings backend and the keychain switch.
// Call it after the X server has started (a nested Xephyr needs the developer's display), before the first window. Returns the data
// home. Everything lives under `root`, which the caller removes.
inline std::filesystem::path isolate(const std::filesystem::path& root) {
  namespace fs = std::filesystem;
  std::error_code ignored;
  fs::remove_all(root, ignored);
  for (const char* sub : {"home", "data", "config", "cache", "state", "run"}) fs::create_directories(root / sub);
  fs::permissions(root / "run", fs::perms::owner_all, ignored);
  setenv("HOME", (root / "home").c_str(), 1);
  setenv("XDG_DATA_HOME", (root / "data").c_str(), 1);
  setenv("XDG_CONFIG_HOME", (root / "config").c_str(), 1);
  setenv("XDG_CACHE_HOME", (root / "cache").c_str(), 1);
  setenv("XDG_STATE_HOME", (root / "state").c_str(), 1);
  setenv("XDG_RUNTIME_DIR", (root / "run").c_str(), 1);
  for (const char* gone : {"XDG_DOWNLOAD_DIR", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS", "DBUS_STARTER_ADDRESS", "DBUS_STARTER_BUS_TYPE",
                           "GNOME_KEYRING_CONTROL", "XAUTHORITY"})
    unsetenv(gone);
  // A bus address with nothing behind it: nothing to connect to, and no daemon launched for want of an address.
  const std::string dead = "unix:path=" + (root / "no-bus").string();
  setenv("DBUS_SESSION_BUS_ADDRESS", dead.c_str(), 1);
  setenv("DBUS_SYSTEM_BUS_ADDRESS", dead.c_str(), 1);
  setenv("GSETTINGS_BACKEND", "memory", 1);
  setenv("NO_AT_BRIDGE", "1", 1);
  setenv("GTK_USE_PORTAL", "0", 1);
  setenv("OTOMANCER_KEYCHAIN", "off", 1);
  return root / "data";
}

// The whole screen as 0xRRGGBB pixels, a sample of them.
inline std::vector<uint32_t> screen(Display* d) {
  XImage* image = XGetImage(d, DefaultRootWindow(d), 0, 0, kWidth, kHeight, AllPlanes, ZPixmap);
  std::vector<uint32_t> pixels;
  if (!image) return pixels;
  for (unsigned y = 0; y < kHeight; ++y)
    for (unsigned x = 0; x < kWidth; ++x) pixels.push_back(static_cast<uint32_t>(XGetPixel(image, x, y)) & 0xFFFFFF);
  XDestroyImage(image);
  return pixels;
}
inline size_t distinctColours(const std::vector<uint32_t>& p) {
  std::vector<uint32_t> seen;
  for (size_t i = 0; i < p.size(); i += 5)
    if (std::find(seen.begin(), seen.end(), p[i]) == seen.end() && seen.size() < 5000) seen.push_back(p[i]);
  return seen.size();
}
inline size_t differingPixels(const std::vector<uint32_t>& a, const std::vector<uint32_t>& b) {
  size_t n = 0;
  for (size_t i = 0; i < a.size() && i < b.size(); ++i) n += a[i] != b[i];
  return n;
}
// Strongly coloured pixels: the page has its Macro colours, a plain GTK label has none.
inline size_t colouredPixels(const std::vector<uint32_t>& p) {
  return static_cast<size_t>(std::count_if(p.begin(), p.end(), [](uint32_t v) {
    const int r = v >> 16 & 255, g = v >> 8 & 255, b = v & 255;
    return std::max({r, g, b}) - std::min({r, g, b}) > 80;
  }));
}
inline void saveShot(const std::vector<uint32_t>& p, const char* name) {
  const char* dir = std::getenv("OTOMANCER_GUI_SHOTS");
  if (!dir || p.empty()) return;
  const std::string path = std::string(dir) + "/" + name + ".ppm";
  if (FILE* f = std::fopen(path.c_str(), "wb")) {
    std::fprintf(f, "P6\n%u %u\n255\n", kWidth, kHeight);
    for (uint32_t v : p) std::fputc(static_cast<int>(v >> 16 & 255), f), std::fputc(static_cast<int>(v >> 8 & 255), f), std::fputc(static_cast<int>(v & 255), f);
    std::fclose(f);
  }
}

// Runs the host's timer (as the host would, every 16 ms) until `done` or `seconds` pass.
template <class Done>
inline bool pump(Host& h, int seconds, Done done) {
  const auto until = Clock::now() + std::chrono::seconds(seconds);
  while (Clock::now() < until) {
    h.fireTimer();
    if (done()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(16));
  }
  return done();
}

// Where the X keyboard focus is.
inline Window focused(Display* d) {
  Window w = 0;
  int revert = 0;
  XGetInputFocus(d, &w, &revert);
  return w;
}
struct Point {
  int x = 0, y = 0;
};

// The page's own account of where it is (OTOMANCER_GUI_TEST, plugin/src/gui/webview.cpp, only in the test build of the webview module):
// the helper writes the rectangles of the elements that carry a `data-testid`, the X window of its top window and the webview's place
// in it, about every 100 ms. A sample counts only if it was asked for after this call, so a layout that has just changed (or the file
// of a helper that has since gone) is not read stale. Nullopt: no such sample, with that element if one is named, in 10 seconds.
inline std::optional<choc::value::Value> sample(Host& h, const std::string& layoutFile, const char* id = nullptr) {
  const double asked = static_cast<double>(std::chrono::duration_cast<std::chrono::microseconds>(Clock::now().time_since_epoch()).count());
  std::optional<choc::value::Value> found;
  pump(h, 10, [&] {
    std::ifstream in(layoutFile);
    const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    if (text.empty()) return false;
    try {
      auto v = choc::json::parse(text);
      if (v["at"].getWithDefault<double>(0) < asked || !v.hasObjectMember("window") || (id && !v["rects"].hasObjectMember(id))) return false;
      found = std::move(v);
      return true;
    } catch (const std::exception&) {  // a file read while it is being replaced
      return false;
    }
  });
  return found;
}

// Where the webview is on the screen, in device pixels: its helper window's origin (the X window the page names) plus the webview's
// place in it.
inline Point originOf(Display* d, const choc::value::Value& s) {
  int x = 0, y = 0;
  Window ignored;
  XTranslateCoordinates(d, static_cast<Window>(s["window"].getWithDefault<int64_t>(0)), DefaultRootWindow(d), 0, 0, &x, &y, &ignored);
  return {x + static_cast<int>(s["offset"][0].getWithDefault<int64_t>(0)), y + static_cast<int>(s["offset"][1].getWithDefault<int64_t>(0))};
}

inline std::optional<Point> webviewOrigin(Host& h, Display* d, const std::string& layoutFile) {
  const auto s = sample(h, layoutFile);
  if (!s) return std::nullopt;
  return originOf(d, *s);
}

// Where a control is, on the X screen: the point of the element the page marks `data-testid=<id>` that is at its horizontal centre and
// `down` of its height from the top (0.5: the centre). Nullopt: no such element is on the page (and visible) within 10 seconds.
inline std::optional<Point> where(Host& h, Display* d, const std::string& layoutFile, const char* id, double down = 0.5) {
  const auto s = sample(h, layoutFile, id);
  if (!s) return std::nullopt;
  const auto r = (*s)["rects"][id];
  const double scale = (*s)["scale"].getWithDefault<double>(1);
  const Point o = originOf(d, *s);
  return Point{o.x + static_cast<int>(std::lround((r[0].getWithDefault<double>(0) + r[2].getWithDefault<double>(0) / 2) * scale)),
               o.y + static_cast<int>(std::lround((r[1].getWithDefault<double>(0) + r[3].getWithDefault<double>(0) * down) * scale))};
}

inline void click(Display* d, Point p) {
  const int x = p.x, y = p.y;
  XTestFakeMotionEvent(d, 0, x, y, 0);
  XTestFakeButtonEvent(d, 1, True, 0);
  XTestFakeButtonEvent(d, 1, False, 0);
  XFlush(d);
}
// The mouse wheel, `notches` steps down (positive) or up, with the pointer at `p`.
inline void wheel(Display* d, Point p, int notches) {
  XTestFakeMotionEvent(d, 0, p.x, p.y, 0);
  for (int i = 0; i < std::abs(notches); ++i) {
    XTestFakeButtonEvent(d, notches > 0 ? 5 : 4, True, 0);
    XTestFakeButtonEvent(d, notches > 0 ? 5 : 4, False, 0);
  }
  XFlush(d);
}
inline void pressKey(Display* d, KeySym key) {
  const KeyCode code = XKeysymToKeycode(d, key);
  XTestFakeKeyEvent(d, code, True, 0);
  XTestFakeKeyEvent(d, code, False, 0);
  XFlush(d);
}
// The key presses that reached the windows this process selected them on (the one playing the Plugin host's).
inline int keyPresses(Display* d) {
  XSync(d, False);
  int n = 0;
  XEvent e;
  while (XCheckMaskEvent(d, KeyPressMask | KeyReleaseMask, &e)) n += e.type == KeyPress;
  return n;
}

// A window the test asks about may have gone (a dialog that closed): the answer is then an error to ignore, not the end of the process.
inline int ignoreXErrors(Display*, XErrorEvent*) { return 0; }

// The top-level windows of the X screen (the children of the root), and the one that appeared after `before` was taken and is
// mapped and at least 200 x 150: a dialog the webview's helper opened (the file chooser). Nullopt: none within `seconds`.
inline std::vector<Window> topLevels(Display* d) {
  Window root, parent, *kids = nullptr;
  unsigned n = 0;
  std::vector<Window> out;
  if (XQueryTree(d, DefaultRootWindow(d), &root, &parent, &kids, &n) && kids) out.assign(kids, kids + n);
  if (kids) XFree(kids);
  return out;
}
inline std::optional<Window> newDialog(Host& h, Display* d, const std::vector<Window>& before, int seconds) {
  std::optional<Window> found;
  pump(h, seconds, [&] {
    for (Window w : topLevels(d)) {
      if (std::find(before.begin(), before.end(), w) != before.end()) continue;
      XWindowAttributes a;
      if (XGetWindowAttributes(d, w, &a) && a.map_state == IsViewable && a.width >= 200 && a.height >= 150) {
        found = w;
        return true;
      }
    }
    return false;
  });
  return found;
}
// Key events for printable ASCII (Shift where the key needs it), one at a time with the timer running between them.
inline void typeKeys(Host& h, Display* d, const std::string& text) {
  for (char c : text) {
    KeySym sym = static_cast<KeySym>(static_cast<unsigned char>(c));  // Latin-1 keysyms are the characters
    const KeyCode code = XKeysymToKeycode(d, sym);
    if (!code) continue;
    const bool shift = XkbKeycodeToKeysym(d, code, 0, 0) != sym;
    const KeyCode shiftCode = XKeysymToKeycode(d, XK_Shift_L);
    if (shift) XTestFakeKeyEvent(d, shiftCode, True, 0);
    XTestFakeKeyEvent(d, code, True, 0);
    XTestFakeKeyEvent(d, code, False, 0);
    if (shift) XTestFakeKeyEvent(d, shiftCode, False, 0);
    XFlush(d);
    for (int i = 0; i < 3; ++i) {  // ~50 ms, the timer running
      h.fireTimer();
      std::this_thread::sleep_for(std::chrono::milliseconds(16));
    }
  }
}
inline void pressWith(Display* d, KeySym modifier, KeySym key) {
  XTestFakeKeyEvent(d, XKeysymToKeycode(d, modifier), True, 0);
  pressKey(d, key);
  XTestFakeKeyEvent(d, XKeysymToKeycode(d, modifier), False, 0);
  XFlush(d);
}

// A file offered the way another program offers it: on the clipboard as an image (what a copy in an image viewer leaves) and as the thing
// being dragged (the XDND protocol, `text/uri-list`). The test is the source, with real X selections and client messages, so the webview
// sees what a desktop would send it. `service` answers the requests that come back; call it in every wait loop while an offer is open.
struct FileOffer {
  Display* d;
  Window w;
  std::string bytes, uri;
  Atom clipboard, xdndSelection, targets, jpeg, uriList, enter, position, status, drop, finished, copy, aware;
  bool accepted = false, done = false, served = false;
  std::vector<std::string> asked;  // the targets requested of the selection owner, by name

  FileOffer(Display* display, const std::filesystem::path& file, const char* imageType = "image/jpeg") : d(display) {
    std::ifstream in(file, std::ios::binary);
    bytes.assign(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>());
    uri = "file://" + file.string() + "\r\n";
    w = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, 10, 10, 0, 0, 0);
    auto atom = [&](const char* n) { return XInternAtom(d, n, False); };
    clipboard = atom("CLIPBOARD");
    xdndSelection = atom("XdndSelection");
    targets = atom("TARGETS");
    jpeg = atom(imageType);
    uriList = atom("text/uri-list");
    enter = atom("XdndEnter");
    position = atom("XdndPosition");
    status = atom("XdndStatus");
    drop = atom("XdndDrop");
    finished = atom("XdndFinished");
    copy = atom("XdndActionCopy");
    aware = atom("XdndAware");
  }
  ~FileOffer() { XDestroyWindow(d, w); }
  void copyToClipboard() {
    XSetSelectionOwner(d, clipboard, w, CurrentTime);
    XFlush(d);
  }
  // Answers selection requests (the webview asking for what is on offer) and notes the drag's replies.
  void service() {
    XEvent e;
    while (XCheckTypedWindowEvent(d, w, SelectionRequest, &e)) {
      const XSelectionRequestEvent& r = e.xselectionrequest;
      XEvent reply = {};
      reply.xselection = {SelectionNotify, 0, True, d, r.requestor, r.selection, r.target, None, r.time};
      {
        char* name = XGetAtomName(d, r.target);
        asked.push_back(name ? name : "?");
        if (name) XFree(name);
      }
      const Atom property = r.property ? r.property : r.target;
      if (r.target == targets) {
        const Atom list[] = {targets, r.selection == clipboard ? jpeg : uriList};
        XChangeProperty(d, r.requestor, property, XA_ATOM, 32, PropModeReplace, reinterpret_cast<const unsigned char*>(list), 2);
        reply.xselection.property = property;
      } else if (r.target == jpeg && r.selection == clipboard) {
        XChangeProperty(d, r.requestor, property, jpeg, 8, PropModeReplace, reinterpret_cast<const unsigned char*>(bytes.data()), static_cast<int>(bytes.size()));
        reply.xselection.property = property;
        served = true;
      } else if (r.target == uriList && r.selection == xdndSelection) {
        XChangeProperty(d, r.requestor, property, uriList, 8, PropModeReplace, reinterpret_cast<const unsigned char*>(uri.data()), static_cast<int>(uri.size()));
        reply.xselection.property = property;
        served = true;
      }
      XSendEvent(d, r.requestor, False, 0, &reply);
      XFlush(d);
    }
    while (XCheckTypedWindowEvent(d, w, ClientMessage, &e)) {
      if (e.xclient.message_type == status) accepted = e.xclient.data.l[1] & 1;
      if (e.xclient.message_type == finished) done = true;
    }
  }
  // The deepest window at `p` that says it takes drops (XdndAware), and its protocol version.
  std::optional<std::pair<Window, int>> targetAt(Point p) {
    std::optional<std::pair<Window, int>> found;
    Window cur = DefaultRootWindow(d);
    for (int depth = 0; depth < 16 && cur; ++depth) {
      Atom type;
      int format;
      unsigned long n, after;
      unsigned char* data = nullptr;
      if (XGetWindowProperty(d, cur, aware, 0, 1, False, XA_ATOM, &type, &format, &n, &after, &data) == Success && data) {
        if (n == 1) found = {cur, static_cast<int>(std::min<unsigned long>(5, *reinterpret_cast<unsigned long*>(data)))};
        XFree(data);
      }
      int lx, ly;
      Window child = 0;
      XTranslateCoordinates(d, DefaultRootWindow(d), cur, p.x, p.y, &lx, &ly, &child);
      cur = child;
    }
    return found;
  }
  void send(Window target, Atom type, long a, long b, long c, long dd, long e) {
    XEvent m = {};
    m.xclient = {ClientMessage, 0, True, d, target, type, 32, {}};
    m.xclient.data.l[0] = static_cast<long>(w);
    m.xclient.data.l[1] = a;
    m.xclient.data.l[2] = b;
    m.xclient.data.l[3] = c;
    m.xclient.data.l[4] = dd;
    (void)e;
    XSendEvent(d, target, False, NoEventMask, &m);
    XFlush(d);
  }
  // Drags the file over `p` and lets go, as a file manager does. Returns whether the target accepted and finished the drop.
  bool dragTo(Host& h, Point p) {
    accepted = done = false;
    XSetSelectionOwner(d, xdndSelection, w, CurrentTime);
    const auto target = targetAt(p);
    if (!target) return false;
    send(target->first, enter, static_cast<long>(target->second) << 24, static_cast<long>(uriList), 0, 0, 0);
    for (int i = 0; i < 3; ++i) {
      send(target->first, position, 0, (static_cast<long>(p.x) << 16) | (p.y & 0xFFFF), CurrentTime, static_cast<long>(copy), 0);
      pump(h, 1, [&] { service(); return accepted; });
    }
    if (!accepted) return false;
    send(target->first, drop, 0, CurrentTime, 0, 0, 0);
    return pump(h, 10, [&] { service(); return done; });
  }
};

// Runs the timer and the audio together for `seconds`, as a host does, and returns the loudest block's RMS.
inline double listen(Host& h, double seconds) {
  double loudest = 0.0;
  float l[512], r[512];
  uint64_t at = 0;
  const auto until = Clock::now() + std::chrono::milliseconds(static_cast<int>(seconds * 1000));
  while (Clock::now() < until) {
    h.fireTimer();
    for (int i = 0; i < 6; ++i, at += 512) {  // ~64 ms of audio per 16 ms turn: more than needed, and cheap
      h.block(nullptr, 0, at, 512, l, r);
      double sum = 0.0;
      for (float v : l) sum += static_cast<double>(v) * v;
      loudest = std::max(loudest, std::sqrt(sum / 512.0));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(16));
  }
  return loudest;
}

inline Window makeWindow(Display* d) {
  Window w = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, kWidth, kHeight, 0, 0, 0x202020);
  XMapWindow(d, w);
  XSync(d, False);
  return w;
}

// The Patch's name, whether the JSON is the Patch or a Library entry that holds it.
inline std::string nameOf(const std::string& json) {
  const auto v = choc::json::parse(json);
  const auto patch = v.hasObjectMember("patch") ? v["patch"] : v;
  return std::string(patch["name"].getString());
}

inline double macroValue(const std::string& json, int index) {
  const auto v = choc::json::parse(json);
  const auto patch = v.hasObjectMember("patch") ? v["patch"] : v;
  return patch["macros"][index]["value"].getWithDefault<double>(-1);
}

}  // namespace gui
