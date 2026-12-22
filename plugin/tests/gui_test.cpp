// The Plugin's window for real (docs/plugin-window.md): the helper process opens its webview inside an X window on a virtual
// display (Xvfb, or a nested Xephyr where there is a display), and the page and the instance talk through the CLAP gui and
// timer-support extensions, driven here as a host would. What it shows: the page loads from the embedded assets with no network,
// opens on the instance's Patch and Macro positions, follows automation, survives closing and reopening the window, and paints.
// With no way to get an X display the test is skipped (exit code 77).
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
#include <X11/keysym.h>
#include <X11/extensions/XTest.h>

extern char** environ;
using testhost::Host;
using Clock = std::chrono::steady_clock;

namespace {

constexpr int kSkip = 77;
constexpr unsigned kWidth = 1100, kHeight = 1000;

bool onPath(const char* name) {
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

// The whole screen as 0xRRGGBB pixels, a sample of them.
std::vector<uint32_t> screen(Display* d) {
  XImage* image = XGetImage(d, DefaultRootWindow(d), 0, 0, kWidth, kHeight, AllPlanes, ZPixmap);
  std::vector<uint32_t> pixels;
  if (!image) return pixels;
  for (unsigned y = 0; y < kHeight; ++y)
    for (unsigned x = 0; x < kWidth; ++x) pixels.push_back(static_cast<uint32_t>(XGetPixel(image, x, y)) & 0xFFFFFF);
  XDestroyImage(image);
  return pixels;
}
size_t distinctColours(const std::vector<uint32_t>& p) {
  std::vector<uint32_t> seen;
  for (size_t i = 0; i < p.size(); i += 5)
    if (std::find(seen.begin(), seen.end(), p[i]) == seen.end() && seen.size() < 5000) seen.push_back(p[i]);
  return seen.size();
}
size_t differingPixels(const std::vector<uint32_t>& a, const std::vector<uint32_t>& b) {
  size_t n = 0;
  for (size_t i = 0; i < a.size() && i < b.size(); ++i) n += a[i] != b[i];
  return n;
}
// Strongly coloured pixels: the page has its Macro colours, a plain GTK label has none.
size_t colouredPixels(const std::vector<uint32_t>& p) {
  return static_cast<size_t>(std::count_if(p.begin(), p.end(), [](uint32_t v) {
    const int r = v >> 16 & 255, g = v >> 8 & 255, b = v & 255;
    return std::max({r, g, b}) - std::min({r, g, b}) > 80;
  }));
}
void saveShot(const std::vector<uint32_t>& p, const char* name) {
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
bool pump(Host& h, int seconds, Done done) {
  const auto until = Clock::now() + std::chrono::seconds(seconds);
  while (Clock::now() < until) {
    h.fireTimer();
    if (done()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(16));
  }
  return done();
}

// Where the X keyboard focus is.
Window focused(Display* d) {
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
std::optional<choc::value::Value> sample(Host& h, const std::string& layoutFile, const char* id = nullptr) {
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
Point originOf(Display* d, const choc::value::Value& s) {
  int x = 0, y = 0;
  Window ignored;
  XTranslateCoordinates(d, static_cast<Window>(s["window"].getWithDefault<int64_t>(0)), DefaultRootWindow(d), 0, 0, &x, &y, &ignored);
  return {x + static_cast<int>(s["offset"][0].getWithDefault<int64_t>(0)), y + static_cast<int>(s["offset"][1].getWithDefault<int64_t>(0))};
}

std::optional<Point> webviewOrigin(Host& h, Display* d, const std::string& layoutFile) {
  const auto s = sample(h, layoutFile);
  if (!s) return std::nullopt;
  return originOf(d, *s);
}

// Where a control is, on the X screen: the point of the element the page marks `data-testid=<id>` that is at its horizontal centre and
// `down` of its height from the top (0.5: the centre). Nullopt: no such element is on the page (and visible) within 10 seconds.
std::optional<Point> where(Host& h, Display* d, const std::string& layoutFile, const char* id, double down = 0.5) {
  const auto s = sample(h, layoutFile, id);
  if (!s) return std::nullopt;
  const auto r = (*s)["rects"][id];
  const double scale = (*s)["scale"].getWithDefault<double>(1);
  const Point o = originOf(d, *s);
  return Point{o.x + static_cast<int>(std::lround((r[0].getWithDefault<double>(0) + r[2].getWithDefault<double>(0) / 2) * scale)),
               o.y + static_cast<int>(std::lround((r[1].getWithDefault<double>(0) + r[3].getWithDefault<double>(0) * down) * scale))};
}

void click(Display* d, Point p) {
  const int x = p.x, y = p.y;
  XTestFakeMotionEvent(d, 0, x, y, 0);
  XTestFakeButtonEvent(d, 1, True, 0);
  XTestFakeButtonEvent(d, 1, False, 0);
  XFlush(d);
}
void pressKey(Display* d, KeySym key) {
  const KeyCode code = XKeysymToKeycode(d, key);
  XTestFakeKeyEvent(d, code, True, 0);
  XTestFakeKeyEvent(d, code, False, 0);
  XFlush(d);
}
// The key presses that reached the windows this process selected them on (the one playing the Plugin host's).
int keyPresses(Display* d) {
  XSync(d, False);
  int n = 0;
  XEvent e;
  while (XCheckMaskEvent(d, KeyPressMask | KeyReleaseMask, &e)) n += e.type == KeyPress;
  return n;
}

// Runs the timer and the audio together for `seconds`, as a host does, and returns the loudest block's RMS.
double listen(Host& h, double seconds) {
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

Window makeWindow(Display* d) {
  Window w = XCreateSimpleWindow(d, DefaultRootWindow(d), 0, 0, kWidth, kHeight, 0, 0, 0x202020);
  XMapWindow(d, w);
  XSync(d, False);
  return w;
}

// The Patch's name, whether the JSON is the Patch or a Library entry that holds it.
std::string nameOf(const std::string& json) {
  const auto v = choc::json::parse(json);
  const auto patch = v.hasObjectMember("patch") ? v["patch"] : v;
  return std::string(patch["name"].getString());
}

double macroValue(const std::string& json, int index) {
  const auto v = choc::json::parse(json);
  const auto patch = v.hasObjectMember("patch") ? v["patch"] : v;
  return patch["macros"][index]["value"].getWithDefault<double>(-1);
}

}  // namespace

int main() {
  if (!std::getenv("OTOMANCER_UI_HELPER")) {
    std::fprintf(stderr, "gui_test: OTOMANCER_UI_HELPER is not set\n");
    return 2;
  }
  XServer server;
  if (!server.start()) {
    std::fprintf(stderr, "gui_test: skipped: no Xvfb, and no display to nest Xephyr in\n");
    return kSkip;
  }
  // The helper process is a child of this one: it must open on the virtual display and never on the developer's own.
  setenv("DISPLAY", server.display.c_str(), 1);
  unsetenv("WAYLAND_DISPLAY");
  Display* d = XOpenDisplay(server.display.c_str());
  if (!d) {
    std::fprintf(stderr, "gui_test: cannot open %s\n", server.display.c_str());
    return 2;
  }

  // Never the developer's own remembered size.
  const std::filesystem::path dataHome = std::filesystem::temp_directory_path() / ("otomancer_gui_test_" + std::to_string(getpid()));
  setenv("XDG_DATA_HOME", dataHome.c_str(), 1);
  // The helper's test hook: where the page's controls are, so no click depends on the layout or on the language (the hook is off
  // without this variable). The page's testids are the interface: macro-knob-0, pattern-latch, open-library, rail-search, keyboard.
  std::filesystem::create_directories(dataHome);
  const std::string layoutFile = (dataHome / "layout.json").string();
  setenv("OTOMANCER_GUI_TEST", layoutFile.c_str(), 1);

  Host h;
  size_t count = 0;
  const otomancer::FactoryPreset* presets = otomancer::factoryPresets(&count);
  const otomancer::FactoryPreset& preset = presets[3];
  CHECK(h.loadPreset(preset.loadKey));
  h.instrument()->setParam(1, 0.3);
  h.render({}, 1024, 512);
  const std::string original = h.instrument()->patchJson(0);
  const std::string presetName = nameOf(original);
  const uint32_t revisionBefore = h.instrument()->revision();

  const clap_plugin_gui* gui = h.guiExt();
  CHECK(gui != nullptr);
  if (!gui) return 1;
  CHECK(gui->is_api_supported(h.plugin(), CLAP_WINDOW_API_X11, false));
  CHECK(!gui->is_api_supported(h.plugin(), CLAP_WINDOW_API_X11, true));
  CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
  Window win = makeWindow(d);
  clap_window parent = {};
  parent.api = CLAP_WINDOW_API_X11;
  parent.x11 = win;
  CHECK(gui->set_parent(h.plugin(), &parent));
  CHECK(h.timerRegistered());
  CHECK(h.timerPeriod() > 0 && h.timerPeriod() <= 33);
  CHECK(gui->set_size(h.plugin(), kWidth, kHeight));
  CHECK(gui->show(h.plugin()));

  // The page opens (from the embedded assets: nothing else is reachable), asks for the state and mounts on it. It must not write the
  // Patch back: the instance already holds it, with its own JSON.
  pump(h, 6, [] { return false; });
  CHECK(h.instrument()->revision() == revisionBefore);
  CHECK(h.instrument()->patchJson(0) == original);
  pump(h, 4, [] { return false; });  // let it paint
  const auto first = screen(d);
  saveShot(first, "opened");
  CHECK(distinctColours(first) > 40);  // a page, not a blank window
  CHECK(colouredPixels(first) > 500);

  // A click on the on-screen keyboard (a real X pointer event, through XTest) sounds in the instance, and the note ends with the click.
  const auto keyboard = where(h, d, layoutFile, "keyboard");
  CHECK(keyboard.has_value());
  if (!keyboard) return 1;
  XTestFakeMotionEvent(d, 0, keyboard->x, keyboard->y, 0);
  XTestFakeButtonEvent(d, 1, True, 0);
  XFlush(d);
  CHECK(listen(h, 1.5) > 0.001);
  XTestFakeButtonEvent(d, 1, False, 0);
  XFlush(d);
  listen(h, 3.0);  // the release tail
  CHECK(listen(h, 0.5) < 1e-4);

  // Turning a Macro knob with the pointer moves the host parameter, and the host hears it as one gesture (begin, values, end).
  h.clearSent();
  const double before0 = h.instrument()->param(0);
  // The drag starts at the knob's centre, where the needle's foot is (it once caught the press, see MacroPanel.svelte's `.face`).
  const auto knob = where(h, d, layoutFile, "macro-knob-0");
  CHECK(knob.has_value());
  if (!knob) return 1;
  XTestFakeMotionEvent(d, 0, knob->x, knob->y, 0);
  XTestFakeButtonEvent(d, 1, True, 0);
  XFlush(d);
  listen(h, 0.3);
  for (int y = knob->y; y >= knob->y - 80; y -= 10) {
    XTestFakeMotionEvent(d, 0, knob->x, y, 0);
    XFlush(d);
    listen(h, 0.05);
  }
  XTestFakeButtonEvent(d, 1, False, 0);
  XFlush(d);
  listen(h, 1.0);  // the gesture ends once the move has been still
  int begins = 0, ends = 0, values = 0;
  for (const testhost::OutEvent& e : h.sent()) {
    if (e.id != 0) continue;
    begins += e.type == CLAP_EVENT_PARAM_GESTURE_BEGIN;
    ends += e.type == CLAP_EVENT_PARAM_GESTURE_END;
    values += e.type == CLAP_EVENT_PARAM_VALUE;
  }
  CHECK(begins == 1 && ends == 1 && values >= 4);  // a drag: the value follows the pointer up
  CHECK(h.instrument()->param(0) > 0.6);  // dragged towards the top of the knob
  h.instrument()->setParam(0, before0);

  // Automation moves a Macro: the knob moves (the picture changes), and nothing the UI sends back changes the instance's value.
  h.render({testhost::Event{0, testhost::Event::Param, 2, 0, 0}}, 16, 16);  // (a zero-value event at frame 0: nothing yet)
  testhost::Event moveMacro3{10, testhost::Event::Param, 3, 0, 0};
  moveMacro3.value = 0.9;
  h.render({moveMacro3}, 512, 512);
  pump(h, 3, [] { return false; });
  const auto second = screen(d);
  saveShot(second, "automated");
  CHECK(differingPixels(first, second) > 30);
  CHECK_NEAR(h.instrument()->param(3), 0.9, 1e-9);

  // A Factory Patch chosen in the host's browser while the window is open shows at once: the UI takes it and does not send it back.
  const otomancer::FactoryPreset& other = presets[7];
  const uint32_t before = h.instrument()->revision();
  CHECK(h.loadPreset(other.loadKey));
  const std::string otherJson = h.instrument()->patchJson(0);
  pump(h, 4, [] { return false; });
  const auto third = screen(d);
  saveShot(third, "preset");
  CHECK(differingPixels(second, third) > 300);
  CHECK(h.instrument()->patchJson(0) == otherJson);  // not rewritten by the UI: it was told, not asked
  CHECK(h.instrument()->revision() == before + 1);

  // Closing and reopening the window loses nothing.
  const double macro3 = h.instrument()->param(3);
  gui->destroy(h.plugin());
  CHECK(!h.timerRegistered());
  CHECK(h.instrument()->patchJson(0) == otherJson);
  CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
  Window again = makeWindow(d);
  parent.x11 = again;
  CHECK(gui->set_parent(h.plugin(), &parent));
  CHECK(gui->set_size(h.plugin(), kWidth, kHeight));
  CHECK(gui->show(h.plugin()));
  pump(h, 6, [] { return false; });
  CHECK(h.instrument()->patchJson(0) == otherJson);
  CHECK(h.instrument()->param(3) == macro3);
  const auto reopened = screen(d);
  CHECK(distinctColours(reopened) > 40);
  CHECK(differingPixels(reopened, third) < 20000);  // the same window as before it was closed (not identical: the knobs sit where automation left them)
  saveShot(reopened, "reopened");
  // The keyboard stays with the Plugin host. This process plays its window: it has the X focus, as a DAW's does, and the
  // pointer is over the webview, which is where X would otherwise deliver the keys.
  XSelectInput(d, again, KeyPressMask | KeyReleaseMask);
  XSetInputFocus(d, again, RevertToParent, CurrentTime);
  const auto where0 = webviewOrigin(h, d, layoutFile);
  CHECK(where0.has_value());
  if (!where0) return 1;
  const Point origin = *where0;
  XTestFakeMotionEvent(d, 0, origin.x + static_cast<int>(kWidth) / 2, origin.y + 200, 0);  // over the webview
  XFlush(d);
  listen(h, 0.5);
  keyPresses(d);
  pressKey(d, XK_space);
  pressKey(d, XK_z);
  pressKey(d, XK_q);
  CHECK(listen(h, 1.0) < 1e-4);  // no note
  CHECK(keyPresses(d) == 3);
  // Nor after a click on a control that is not a text field (Latch), which would keep the space bar in a web page.
  const auto latch = where(h, d, layoutFile, "pattern-latch");
  CHECK(latch.has_value());
  if (!latch) return 1;
  click(d, *latch);
  listen(h, 0.5);
  keyPresses(d);
  pressKey(d, XK_space);
  listen(h, 0.3);
  CHECK(keyPresses(d) == 1);
  CHECK(focused(d) == again);
  click(d, *latch);  // Latch off again

  // A text field takes the keyboard: the Library's search.
  const auto library = where(h, d, layoutFile, "open-library");
  CHECK(library.has_value());
  if (!library) return 1;
  click(d, *library);
  listen(h, 1.0);
  const auto drawer = screen(d);
  saveShot(drawer, "drawer");
  const auto search = where(h, d, layoutFile, "rail-search");  // in the drawer that just opened
  CHECK(search.has_value());
  if (!search) return 1;
  click(d, *search);
  listen(h, 1.0);
  keyPresses(d);
  CHECK(focused(d) != again);
  const auto empty = screen(d);
  pressKey(d, XK_z);
  pressKey(d, XK_q);
  CHECK(listen(h, 1.0) < 1e-4);
  CHECK(keyPresses(d) == 0);
  const auto typed = screen(d);
  saveShot(typed, "typed");
  CHECK(differingPixels(empty, typed) > 100);  // the text went into the field (and filtered the list)
  // Esc leaves the field, and the keyboard goes back.
  pressKey(d, XK_Escape);
  listen(h, 1.0);
  CHECK(focused(d) == again);
  keyPresses(d);
  pressKey(d, XK_space);
  listen(h, 0.3);
  CHECK(keyPresses(d) == 1);
  // The window that had the keyboard is gone by the time the field lets go of it: the Plugin host's window gets it.
  const Window passing = XCreateSimpleWindow(d, DefaultRootWindow(d), 1090, 0, 10, 10, 0, 0, 0);
  XMapWindow(d, passing);
  XSync(d, False);
  XSetInputFocus(d, passing, RevertToNone, CurrentTime);
  click(d, *search);
  listen(h, 1.0);
  XDestroyWindow(d, passing);
  pressKey(d, XK_Escape);
  listen(h, 1.0);
  CHECK(focused(d) == again);
  // A click elsewhere in the Plugin host need not move the X focus (the window manager already has it there): the keyboard
  // is let go all the same.
  click(d, *search);
  listen(h, 1.0);
  CHECK(focused(d) != again);
  XResizeWindow(d, again, 1000, kHeight);
  listen(h, 1.0);
  click(d, Point{origin.x + 1000 + 50, origin.y + 500});  // beside the window, which is now 1000 wide
  listen(h, 1.0);
  CHECK(focused(d) == again);
  keyPresses(d);
  pressKey(d, XK_space);
  listen(h, 0.3);
  CHECK(keyPresses(d) == 1);
  // Back in the field, then the window is closed while it types: the keyboard goes back to the Plugin host.
  click(d, *search);
  listen(h, 1.0);
  CHECK(focused(d) != again);
  gui->destroy(h.plugin());
  listen(h, 0.3);
  CHECK(focused(d) == again);
  XDestroyWindow(d, win);
  XDestroyWindow(d, again);

  // A Plugin host that resizes its window without calling set_size (Bitwig): the window follows, and that size is remembered.
  CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
  uint32_t asked = 0, askedHeight = 0;
  CHECK(gui->get_size(h.plugin(), &asked, &askedHeight));
  Window third_window = makeWindow(d);
  parent.x11 = third_window;
  CHECK(gui->set_parent(h.plugin(), &parent));
  CHECK(gui->show(h.plugin()));
  pump(h, 3, [] { return false; });
  // A window that is not of the size asked for, and never changes, is not the player resizing it: nothing to remember.
  uint32_t w = 0, ht = 0;
  CHECK(gui->get_size(h.plugin(), &w, &ht));
  CHECK(w == asked && ht == askedHeight);
  XResizeWindow(d, third_window, 900, 700);
  XFlush(d);
  CHECK(pump(h, 5, [&] { return gui->get_size(h.plugin(), &w, &ht) && w == 900 && ht == 700; }));
  gui->destroy(h.plugin());
  CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
  CHECK(gui->get_size(h.plugin(), &w, &ht));
  CHECK(w == 900 && ht == 700);
  XDestroyWindow(d, third_window);

  // Where libwebkit2gtk-4.1 cannot be loaded the window says what to install, and the Plugin plays all the same. An empty
  // file in the library's place, first on the loader's path, makes the loader fail on it as it does where it is missing.
  std::ofstream(dataHome / "libwebkit2gtk-4.1.so.0").close();
  setenv("LD_LIBRARY_PATH", dataHome.c_str(), 1);
  Window bare = makeWindow(d);
  parent.x11 = bare;
  CHECK(gui->set_parent(h.plugin(), &parent));
  CHECK(gui->set_size(h.plugin(), kWidth, kHeight));
  CHECK(gui->show(h.plugin()));
  pump(h, 3, [] { return false; });
  const auto message = screen(d);
  saveShot(message, "no-webview");
  CHECK(colouredPixels(message) == 0);  // the message, not the page
  CHECK(distinctColours(message) > 2);  // not the Plugin host's empty window: there is text in it
  CHECK(differingPixels(message, std::vector<uint32_t>(message.size(), message.empty() ? 0 : message[0])) > 500);
  CHECK(h.loadPreset(preset.loadKey));
  testhost::Event on{0, testhost::Event::NoteOn, 60, 100, 0};
  const testhost::Audio audio = h.render({on}, 24000, 512);
  CHECK(std::any_of(audio.left.begin(), audio.left.end(), [](float v) { return std::fabs(v) > 0.001f; }));
  gui->destroy(h.plugin());
  CHECK(!h.timerRegistered());
  XCloseDisplay(d);
  std::filesystem::remove_all(dataHome);
  return finish();
}
