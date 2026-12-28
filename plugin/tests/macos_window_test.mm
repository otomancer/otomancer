// The Plugin's window on macOS, for real (docs/plugin-window.md, macOS): a Plugin host in this process opens the window the way a DAW does
// (CLAP gui, a Cocoa parent view in an NSWindow of its own), and the helper process opens its panel over it. What is checked is what a user
// sees, read from the helper's test hook, with no click, no key and no activation: the panel shows the page and not a grey window; it is not
// the key window; it sits above the host's window and under a window of the host that is in front of it; it follows the host's view when the
// host resizes it without a call; it hides and shows; and the helper is gone when the window is.
// Without a window server the test is skipped (77) unless OTOMANCER_REQUIRE_MACOS_WINDOW is set, as it is in CI: there it fails.
#import <Cocoa/Cocoa.h>

#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <mutex>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <optional>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "check.h"
#include "choc/text/choc_JSON.h"
#include "test_host.h"

extern char** environ;
using testhost::Host;
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;

namespace {

struct State {
  bool panelVisible = false, key = false, occlusionVisible = false, appActive = false;
  int pid = 0, window = 0, hostWindow = 0, level = 0, colours = -1, controlColours = -1;
  std::vector<int> order;
  int frame[4] = {0, 0, 0, 0};
  int recoveries = 0, panelsMade = 0;
  bool gaveUp = false, webviewInPanel = false;
  std::string visibility;
  int frames = 0;
  bool mounted = false;
  std::string raw;
};

fs::path gState;
Host* gOther = nullptr;  // a second instance, whose timer is fired too
std::string gEvidence;  // what a person reading the CI log would want: the helper's own account at the steps that matter, and the log

// Written where OTOMANCER_EVIDENCE_DIR says (CI keeps it), also when the test fails early.
void writeEvidence() {
  const char* dir = std::getenv("OTOMANCER_EVIDENCE_DIR");
  if (!dir || !*dir || gEvidence.empty()) return;
  std::error_code ignored;
  fs::create_directories(dir, ignored);
  std::ofstream(fs::path(dir) / "macos-window-evidence.txt") << gEvidence;
}

std::optional<State> readState() {
  std::ifstream in(gState);
  std::stringstream text;
  text << in.rdbuf();
  if (text.str().empty()) return std::nullopt;
  try {
    const choc::value::Value v = choc::json::parse(text.str());
    State s;
    s.raw = text.str();
    s.panelVisible = v["panelVisible"].getWithDefault<bool>(false);
    s.key = v["key"].getWithDefault<bool>(false);
    s.occlusionVisible = v["occlusionVisible"].getWithDefault<bool>(false);
    s.appActive = v["appActive"].getWithDefault<bool>(false);
    s.pid = static_cast<int>(v["pid"].getWithDefault<int64_t>(0));
    s.window = static_cast<int>(v["window"].getWithDefault<int64_t>(0));
    s.hostWindow = static_cast<int>(v["hostWindow"].getWithDefault<int64_t>(0));
    s.level = static_cast<int>(v["level"].getWithDefault<int64_t>(0));
    s.colours = static_cast<int>(v["colours"].getWithDefault<int64_t>(-1));
    s.controlColours = static_cast<int>(v["controlColours"].getWithDefault<int64_t>(-1));
    s.recoveries = static_cast<int>(v["recoveries"].getWithDefault<int64_t>(0));
    s.panelsMade = static_cast<int>(v["panelsMade"].getWithDefault<int64_t>(0));
    s.gaveUp = v["gaveUp"].getWithDefault<bool>(false);
    s.webviewInPanel = v["webviewInPanel"].getWithDefault<bool>(false);
    const auto order = v["order"];
    for (uint32_t i = 0; i < order.size(); ++i) s.order.push_back(static_cast<int>(order[i].getWithDefault<int64_t>(0)));
    const auto frame = v["frame"];
    for (uint32_t i = 0; i < 4 && i < frame.size(); ++i) s.frame[i] = static_cast<int>(frame[i].getWithDefault<int64_t>(0));
    const auto page = v["page"];
    if (page.isObject()) {
      s.visibility = page["visibility"].getWithDefault<std::string>("");
      s.frames = static_cast<int>(page["frames"].getWithDefault<int64_t>(0));
      s.mounted = page["mounted"].getWithDefault<bool>(false);
    }
    return s;
  } catch (...) {
    return std::nullopt;
  }
}

// The application's own events (windows, the webview's callbacks) and the instance's timer, until `done` or the time is up.
bool pump(Host& h, double seconds, const std::function<bool()>& done) {
  const auto until = Clock::now() + std::chrono::milliseconds(static_cast<int>(seconds * 1000));
  auto lastTimer = Clock::now();
  while (Clock::now() < until) {
    NSEvent* e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.01] inMode:NSDefaultRunLoopMode dequeue:YES];
    if (e) [NSApp sendEvent:e];
    if (Clock::now() - lastTimer >= std::chrono::milliseconds(16)) {
      h.fireTimer();
      if (gOther) gOther->fireTimer();
      lastTimer = Clock::now();
    }
    if (done()) return true;
  }
  return done();
}

bool until(Host& h, double seconds, const std::function<bool(const State&)>& condition) {
  return pump(h, seconds, [&] {
    const auto s = readState();
    return s && condition(*s);
  });
}

// A script for the page, run by the test build of the helper (the page's own bindings, as the page calls them).
void runScript(const std::string& script) { std::ofstream(gState.string() + ".js") << script; }

// A command for the helper's test hook (the file is written whole and renamed into place; the helper reads it within 100 ms).
void command(const std::string& line) {
  const fs::path file = gState.string() + ".cmd", tmp = gState.string() + ".cmd.part";
  std::ofstream(tmp) << line << "\n";
  std::error_code ignored;
  fs::rename(tmp, file, ignored);
}

std::string readLog(const fs::path& root) {
  std::ifstream l(root / "log" / "ui.log");
  std::stringstream t;
  t << l.rdbuf();
  return t.str();
}

// ---- How far and how long the panel lags behind the host's window while it is moved (ticket #41) ----
// The host's window is moved in steps from this process (setFrameOrigin, 6 points every 16 ms, about 375 points a second, 100 steps), and a thread of the test
// reads the screen's own account of both windows' bounds (CGWindowListCreateDescriptionFromArray, no permission needed for bounds) about every
// millisecond. For each reading the panel's lag is how far the host's window is ahead of it, in points, and how long ago the host's window was
// where the panel is now. What this does not show: a real drag is done by WindowServer (the window moves with the mouse, and the host's own
// timers may not run in the drag's run loop mode); here the host moves by calls, and the host's timer is fired by this loop every 16 ms.
struct Reading {
  double t, host, panel;
};
// The x of two windows' bounds in one question (the answers are matched by window number: their order is the system's).
bool windowsX(int first, int second, double* firstX, double* secondX) {
  const void* ids[2] = {reinterpret_cast<const void*>(static_cast<uintptr_t>(first)), reinterpret_cast<const void*>(static_cast<uintptr_t>(second))};
  CFArrayRef wanted = CFArrayCreate(kCFAllocatorDefault, ids, 2, nullptr);
  CFArrayRef info = CGWindowListCreateDescriptionFromArray(wanted);
  CFRelease(wanted);
  bool gotFirst = false, gotSecond = false;
  if (info) {
    for (CFIndex i = 0; i < CFArrayGetCount(info); ++i) {
      auto entry = static_cast<CFDictionaryRef>(CFArrayGetValueAtIndex(info, i));
      int number = 0;
      auto n = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowNumber));
      CGRect r = CGRectZero;
      auto b = static_cast<CFDictionaryRef>(CFDictionaryGetValue(entry, kCGWindowBounds));
      if (!n || !CFNumberGetValue(n, kCFNumberIntType, &number) || !b || !CGRectMakeWithDictionaryRepresentation(b, &r)) continue;
      if (number == first) { *firstX = r.origin.x; gotFirst = true; }
      if (number == second) { *secondX = r.origin.x; gotSecond = true; }
    }
    CFRelease(info);
  }
  return gotFirst && gotSecond;
}
double msSince(Clock::time_point from, Clock::time_point t) { return std::chrono::duration<double, std::milli>(t - from).count(); }

struct Lag {
  std::vector<double> px, ms;
  double finalError = 1e9;
  int readings = 0;
  std::string trace;  // t:host:panel of the readings while moving, for the evidence
};

// One run: the panel is up over `host`; the host moves 100 steps to the right, then the panel settles. `window` is the panel's number.
Lag measureLag(Host& h, NSWindow* host, int panelWindow) {
  Lag lag;
  const int hostNo = static_cast<int>([host windowNumber]);
  std::mutex lock;
  std::vector<Reading> readings;
  std::atomic<bool> run{true};
  const auto t0 = Clock::now();
  std::thread sampler([&] {
    while (run) {
      double hx = 0, px = 0;
      if (windowsX(hostNo, panelWindow, &hx, &px)) {
        std::lock_guard<std::mutex> g(lock);
        readings.push_back({msSince(t0, Clock::now()), hx, px});
      }
    }
  });
  auto spin = [&](double seconds, const std::function<void(double)>& each) {
    const auto start = Clock::now();
    auto lastTimer = start;
    while (msSince(start, Clock::now()) < seconds * 1000) {
      NSEvent* e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.001] inMode:NSDefaultRunLoopMode dequeue:YES];
      if (e) [NSApp sendEvent:e];
      if (Clock::now() - lastTimer >= std::chrono::milliseconds(16)) { h.fireTimer(); lastTimer = Clock::now(); }
      each(msSince(start, Clock::now()));
    }
  };
  spin(0.5, [](double) {});  // at rest: the offset between the two windows
  const double x0 = [host frame].origin.x, y0 = [host frame].origin.y;
  const double moveStart = msSince(t0, Clock::now());
  int step = 0;
  spin(0.016 * 100 + 0.016, [&](double t) {
    while (step < 100 && t >= 16.0 * step) { ++step; [host setFrameOrigin:NSMakePoint(x0 + 6.0 * step, y0)]; }
  });
  const double moveEnd = msSince(t0, Clock::now());
  spin(1.5, [](double) {});  // settles
  run = false;
  sampler.join();
  std::lock_guard<std::mutex> g(lock);
  double offset = 0;
  int n = 0;
  for (const Reading& r : readings)
    if (r.t < moveStart - 50) { offset += r.panel - r.host; ++n; }
  if (n == 0) return lag;
  offset /= n;
  lag.readings = static_cast<int>(readings.size());
  for (const Reading& r : readings) {
    if (r.t < moveStart || r.t > moveEnd) continue;
    const double panelAsHost = r.panel - offset;  // where the host's window would be for the panel to be exactly on it
    lag.px.push_back(r.host - panelAsHost);
    char one[64];
    std::snprintf(one, sizeof one, " %.0f:%.0f:%.0f", r.t - moveStart, r.host - offset * 0, r.panel - offset);
    lag.trace += one;
    double when = r.t;  // when the host's window left the place the panel is at now (none left it yet: no lag)
    for (const Reading& e : readings)
      if (e.host > panelAsHost + 0.5) { when = std::min(when, e.t); break; }
    lag.ms.push_back(std::max(0.0, r.t - when));
  }
  const Reading& last = readings.back();
  lag.finalError = std::fabs((last.panel - offset) - last.host);
  return lag;
}
double percentile(std::vector<double> v, double p) {
  if (v.empty()) return 0;
  std::sort(v.begin(), v.end());
  return v[std::min(v.size() - 1, static_cast<size_t>(p * static_cast<double>(v.size())))];
}
double mean(const std::vector<double>& v) {
  double s = 0;
  for (double d : v) s += d;
  return v.empty() ? 0 : s / static_cast<double>(v.size());
}
std::string describe(const char* label, const Lag& l) {
  char text[400];
  std::snprintf(text, sizeof text, "%s: %zu readings while moving; lag in points mean %.1f, median %.1f, p95 %.1f, max %.1f; lag in ms mean %.1f, median %.1f, p95 %.1f, max %.1f; at rest %.1f points off",
                label, l.ms.size(), mean(l.px), percentile(l.px, 0.5), percentile(l.px, 0.95), percentile(l.px, 1.0), mean(l.ms), percentile(l.ms, 0.5), percentile(l.ms, 0.95), percentile(l.ms, 1.0), l.finalError);
  return text;
}

int indexOf(const std::vector<int>& order, int window) {
  for (size_t i = 0; i < order.size(); ++i)
    if (order[i] == window) return static_cast<int>(i);
  return -1;
}

NSWindow* makeWindow(NSRect frame) {
  NSWindow* w = [[NSWindow alloc] initWithContentRect:frame
                                            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
  [w setReleasedWhenClosed:NO];
  return w;
}

// A window of another process (docs/plugin-window.md, macOS: a program in front of the host's window): this program, started again with
// `--cover X Y W H`, opens a borderless window there at the floating level and keeps it until it is ended (by its pid, by the test).
int coverProcess(char** argv) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
    [NSApp finishLaunching];
    NSWindow* w = [[NSWindow alloc] initWithContentRect:NSMakeRect(std::atoi(argv[2]), std::atoi(argv[3]), std::atoi(argv[4]), std::atoi(argv[5]))
                                              styleMask:NSWindowStyleMaskBorderless
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    [w setReleasedWhenClosed:NO];
    [w setBackgroundColor:[NSColor redColor]];
    [w setLevel:NSFloatingWindowLevel];
    [w orderFrontRegardless];
    for (;;) {
      NSEvent* e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.05] inMode:NSDefaultRunLoopMode dequeue:YES];
      if (e) [NSApp sendEvent:e];
    }
  }
}

bool processExists(int pid) { return pid > 0 && (kill(pid, 0) == 0 || errno == EPERM); }

}  // namespace

// The host that dies: opens a window, says which helper it started, and ends at once with no cleanup, as a host that crashes does.
int hostThatDies(const char* stateFile, const char* pidFile) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp finishLaunching];
    gState = stateFile;
    setenv("OTOMANCER_GUI_TEST", stateFile, 1);
    Host h;
    const clap_plugin_gui* gui = h.guiExt();
    NSWindow* host = makeWindow(NSMakeRect(300, 300, 960, 600));
    if (!gui || !gui->create(h.plugin(), CLAP_WINDOW_API_COCOA, false)) _exit(2);
    clap_window parent = {};
    parent.api = CLAP_WINDOW_API_COCOA;
    parent.cocoa = (__bridge void*)[host contentView];
    if (!gui->set_parent(h.plugin(), &parent)) _exit(3);
    [host makeKeyAndOrderFront:nil];
    gui->show(h.plugin());
    if (!until(h, 60, [](const State& s) { return s.panelVisible; })) _exit(4);
    std::ofstream(pidFile) << readState()->pid;
  }
  _exit(9);
}

int main(int argc, char** argv) {
  if (argc == 6 && std::string(argv[1]) == "--cover") return coverProcess(argv);
  if (argc == 4 && std::string(argv[1]) == "--die-after-open") return hostThatDies(argv[2], argv[3]);
  const char* requireVar = std::getenv("OTOMANCER_REQUIRE_MACOS_WINDOW");
  const bool required = requireVar && *requireVar;
  if (!std::getenv("OTOMANCER_UI_HELPER")) {
    std::fprintf(stderr, "macos_window_test: OTOMANCER_UI_HELPER is not set\n");
    return 2;
  }
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp finishLaunching];  // not activated: a Plugin host may never be the active application
    if ([[NSScreen screens] count] == 0) {
      std::fprintf(stderr, "macos_window_test: no screen (no window server in this session)\n");
      return required ? 1 : 77;
    }

    // Never the developer's own folders, log or remembered size: a folder of this test's own is HOME and the log's.
    const fs::path root = fs::temp_directory_path() / ("otomancer_macos_window_test_" + std::to_string(getpid()));
    std::error_code ignored;
    fs::remove_all(root, ignored);
    fs::create_directories(root / "home");
    setenv("HOME", (root / "home").c_str(), 1);
    setenv("OTOMANCER_LOG_DIR", (root / "log").c_str(), 1);
    gState = root / "state.json";
    std::atexit(writeEvidence);
    setenv("OTOMANCER_GUI_TEST", gState.c_str(), 1);

    Host h;
    CHECK(h.ok());
    const clap_plugin_gui* gui = h.guiExt();
    CHECK(gui != nullptr);
    if (!gui) return 1;
    CHECK(gui->is_api_supported(h.plugin(), CLAP_WINDOW_API_COCOA, false));
    CHECK(!gui->is_api_supported(h.plugin(), CLAP_WINDOW_API_COCOA, true));
    CHECK(!gui->is_api_supported(h.plugin(), CLAP_WINDOW_API_X11, false));
    const char* preferred = nullptr;
    bool floating = true;
    CHECK(gui->get_preferred_api(h.plugin(), &preferred, &floating) && std::string(preferred) == CLAP_WINDOW_API_COCOA && !floating);

    NSWindow* host = makeWindow(NSMakeRect(300, 300, 960, 600));
    auto openOn = [&](Host& hh, NSWindow* win) {
      const clap_plugin_gui* g = hh.guiExt();
      CHECK(g->create(hh.plugin(), CLAP_WINDOW_API_COCOA, false));
      uint32_t w = 0, hgt = 0;
      CHECK(g->get_size(hh.plugin(), &w, &hgt));
      [win setContentSize:NSMakeSize(w, hgt)];
      clap_window parent = {};
      parent.api = CLAP_WINDOW_API_COCOA;
      parent.cocoa = (__bridge void*)[win contentView];
      CHECK(g->set_parent(hh.plugin(), &parent));
      CHECK(hh.timerRegistered());
      [win makeKeyAndOrderFront:nil];
      CHECK(g->show(hh.plugin()));
    };
    auto open = [&]() { openOn(h, host); };
    open();
    std::fprintf(stderr, "the host application is active: %s\n", [NSApp isActive] ? "yes" : "no");

    // 1. The panel is on the screen and shows the page, not a grey window, with nothing clicked and no key pressed.
    CHECK(until(h, 60, [](const State& s) { return s.panelVisible; }));
    CHECK(until(h, 60, [](const State& s) { return s.panelVisible && s.mounted; }));  // the page mounted its app
    const auto shown = readState();
    CHECK(shown.has_value());
    if (!shown) return 1;
    int pid = shown->pid;
    std::fprintf(stderr, "first state: %s\n", shown->raw.c_str());
    gEvidence += "the panel and the page as soon as the panel was on the screen and the page mounted (no click, no key, the host not activated):\n" + shown->raw + "\n\n";
    CHECK(until(h, 15, [](const State& s) { return s.visibility == "visible"; }));  // WebKit counts the page as visible
    // The page draws: frames keep coming, and the window (as the system composes it) shows a page, not one colour. How long that takes,
    // with nothing clicked, is what "grey until I touch it" is about: it must be seconds at most.
    const auto startedAt = Clock::now();
    const bool painted1 = until(h, 20, [&](const State& s) { return required ? s.colours > 40 : (s.colours < 0 || s.colours > 40); });
    CHECK(painted1);
    std::fprintf(stderr, "the window showed the page %.1f s after the panel was on the screen\n",
                 std::chrono::duration<double>(Clock::now() - startedAt).count());
    pump(h, 1.0, [] { return false; });
    const auto painted = readState();
    CHECK(painted.has_value());
    if (!painted) return 1;
    CHECK(painted->frames > shown->frames);  // WebKit draws frames (it draws none for a page it takes to be hidden)
    // The capture must work where it is required to (CI): a capture that cannot be read would pass the check below by not checking.
    CHECK(!required || painted->controlColours >= 0);
    CHECK(!required || painted->colours >= 0);
    CHECK(painted->controlColours < 0 || painted->controlColours >= 2);  // the capture itself sees two colours in a window of two
    if (painted->colours < 0) std::fprintf(stderr, "note: the panel's pixels could not be read in this session; the page's own account stands\n");
    std::fprintf(stderr, "after that: %s\n", painted->raw.c_str());
    gEvidence += "after that:\n" + painted->raw + "\n\n";

    // 2. It did not take the keys when it appeared.
    CHECK(!painted->key);

    // 3. It is above the host's window, at its level, and a window of the host that is in front stays in front of it.
    CHECK(painted->hostWindow == [host windowNumber]);
    CHECK(painted->level == static_cast<int>([host level]));
    {
      const int panelAt = indexOf(painted->order, painted->window), hostAt = indexOf(painted->order, painted->hostWindow);
      CHECK(panelAt >= 0 && hostAt >= 0 && panelAt < hostAt);
    }
    NSWindow* dialog = makeWindow(NSMakeRect(400, 400, 360, 220));  // over the host's view, as a "Save changes?" dialog is
    [dialog makeKeyAndOrderFront:nil];
    CHECK(until(h, 5, [&](const State& s) {
      const int d = indexOf(s.order, static_cast<int>([dialog windowNumber])), p = indexOf(s.order, s.window), w = indexOf(s.order, s.hostWindow);
      return d >= 0 && p >= 0 && w >= 0 && d < p && p < w;
    }));
    // The host's window is brought to the front over the panel: the panel is put back above it, within a moment.
    [host orderFront:nil];
    CHECK(until(h, 5, [](const State& s) {
      const int p = indexOf(s.order, s.window), w = indexOf(s.order, s.hostWindow);
      return p >= 0 && w >= 0 && p < w;
    }));
    [dialog orderOut:nil];

    // 4. The host resizes its view and never calls set_size (Bitwig does): the panel follows, and the instance learns the size.
    [host setContentSize:NSMakeSize(1000, 640)];
    CHECK(until(h, 5, [](const State& s) { return s.frame[2] == 1000 && s.frame[3] == 640; }));
    uint32_t w = 0, hgt = 0;
    CHECK(pump(h, 5, [&] { return gui->get_size(h.plugin(), &w, &hgt) && w == 1000 && hgt == 640; }));

    // 5. The host asks to hide it, and to show it again; and the host's window leaves the screen and comes back.
    CHECK(gui->hide(h.plugin()));
    CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
    CHECK(gui->show(h.plugin()));
    CHECK(until(h, 5, [](const State& s) { return s.panelVisible; }));
    [host orderOut:nil];
    CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
    [host makeKeyAndOrderFront:nil];
    CHECK(until(h, 5, [](const State& s) { return s.panelVisible; }));

    // 5b. Switching to another program and back (Bitwig on a real Mac: the owner's window stayed grey). The host's window is a floating one in a
    // program that is not the active application; it leaves the screen and comes back, and another program's window covers it and goes away.
    // Each time the panel must be on the screen and not occluded, the page visible and drawing frames, and the window showing a page.
    {
      [host setLevel:NSFloatingWindowLevel];
      CHECK(until(h, 5, [](const State& s) { return s.level == static_cast<int>(NSFloatingWindowLevel); }));
      auto drawing = [&](const std::string& when) {
        const bool up = until(h, 20, [](const State& s) { return s.panelVisible && s.occlusionVisible && s.visibility == "visible"; });
        const auto before = readState();
        pump(h, 1.0, [] { return false; });
        const auto after = readState();
        const bool ok = up && before && after && after->frames > before->frames + 5 && (!required || after->colours > 40) && (after->colours < 0 || after->colours > 40);
        std::fprintf(stderr, "5b %s: %s -> %s\n", when.c_str(), ok ? "drawing" : "NOT DRAWING", after ? after->raw.c_str() : "no state");
        gEvidence += "5b " + when + (ok ? ": drawing\n" : ": NOT DRAWING\n") + (after ? after->raw : std::string()) + "\n\n";
        return ok;
      };
      CHECK(drawing("floating host, before"));
      for (int round = 1; round <= 3; ++round) {
        [host orderOut:nil];  // Bitwig's floating window leaves the screen when the user goes to another program
        CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
        pump(h, 0.5, [] { return false; });
        [host orderFront:nil];  // and comes back; this program is still not the active application
        CHECK(until(h, 5, [](const State& s) { return s.panelVisible; }));
        CHECK(drawing("floating host, back from the screen, round " + std::to_string(round)));
      }
      // Another program's window over the whole host window, then gone.
      const NSRect hf = [host frame];
      const std::string self = argv[0], xs = std::to_string(static_cast<int>(hf.origin.x) - 40), ys = std::to_string(static_cast<int>(hf.origin.y) - 40),
                        ws = std::to_string(static_cast<int>(hf.size.width) + 80), hs = std::to_string(static_cast<int>(hf.size.height) + 80);
      char* args[] = {const_cast<char*>(self.c_str()), const_cast<char*>("--cover"), const_cast<char*>(xs.c_str()), const_cast<char*>(ys.c_str()),
                      const_cast<char*>(ws.c_str()), const_cast<char*>(hs.c_str()), nullptr};
      pid_t cover = 0;
      CHECK(posix_spawn(&cover, self.c_str(), nullptr, nullptr, args, environ) == 0);
      const bool covered = until(h, 15, [](const State& s) { return s.panelVisible && !s.occlusionVisible; });
      std::fprintf(stderr, "5b another program's window over the host: panel occluded: %s\n", covered ? "yes" : "no");
      gEvidence += std::string("5b another program's window over the host: panel occluded: ") + (covered ? "yes" : "no") + "\n";
      CHECK(covered);
      // It stays under that window: nothing fights for the screen (the recovery of a panel that is stuck does not apply to a covered one).
      pump(h, 2.0, [] { return false; });
      {
        const auto s = readState();
        CHECK(s && !s->occlusionVisible);
      }
      kill(cover, SIGTERM);
      int coverStatus = 0;
      waitpid(cover, &coverStatus, 0);
      CHECK(drawing("after the other program's window went away"));
      // The host leaves the screen and comes back while the other program's window is there, which goes away after.
      pid_t cover2 = 0;
      CHECK(posix_spawn(&cover2, self.c_str(), nullptr, nullptr, args, environ) == 0);
      CHECK(until(h, 15, [](const State& s) { return s.panelVisible && !s.occlusionVisible; }));
      [host orderOut:nil];
      CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
      [host orderFront:nil];
      CHECK(until(h, 5, [](const State& s) { return s.panelVisible; }));
      kill(cover2, SIGTERM);
      waitpid(cover2, &coverStatus, 0);
      CHECK(drawing("host back while covered, then uncovered"));
      [host setLevel:NSNormalWindowLevel];
      pump(h, 1.0, [] { return false; });
    }

    // Ordinary comings and goings are not a stuck panel: no recovery was done for any of the above.
    CHECK(readLog(root).find("with nothing over it: recovery") == std::string::npos);

    // 5c. A panel that stays occluded with nothing over it (what the owner's log showed in Bitwig; CI could not make the system do it, so the
    // helper's test hook pretends it, and the recovery is run for real: stage 1 a reorder, stage 2 a fresh panel with the same webview, stage 3 the
    // Plugin starts the helper again; then it gives up until the next hide or show; never while the keys are held).
    {
      auto drawingNow = [&](const std::string& when) {
        const bool up = until(h, 20, [](const State& s) { return s.panelVisible && s.occlusionVisible && s.visibility == "visible" && s.webviewInPanel; });
        const auto before = readState();
        pump(h, 1.0, [] { return false; });
        const auto after = readState();
        const bool ok = up && before && after && after->frames > before->frames + 5 && (!required || after->colours > 40);
        std::fprintf(stderr, "5c %s: %s -> %s\n", when.c_str(), ok ? "drawing" : "NOT DRAWING", after ? after->raw.c_str() : "no state");
        gEvidence += "5c " + when + (ok ? ": drawing\n" : ": NOT DRAWING\n") + (after ? after->raw : std::string()) + "\n\n";
        return ok;
      };
      CHECK(drawingNow("before the pretended stuck panel"));
      const auto base = readState();
      CHECK(base.has_value());
      if (!base) return 1;
      const int recoveries0 = base->recoveries, window0 = base->window;
      // Stage 1 cures it: the same panel, ordered again.
      command("stuck 1");
      CHECK(until(h, 15, [&](const State& s) { return s.recoveries == recoveries0 + 1; }));
      CHECK(drawingNow("after stage 1 (reorder)"));
      CHECK(readState()->window == window0 && readState()->recoveries == recoveries0 + 1);
      // The keys are held (a text field has the focus): nothing is done to the panel until they are given back.
      runScript("window.otomancerKeyboard(true)");
      CHECK(until(h, 10, [](const State& s) { return s.key; }));
      pump(h, 0.5, [] { return false; });
      command("stuck 1");
      pump(h, 3.0, [] { return false; });
      CHECK(readState() && readState()->recoveries == recoveries0 + 1 && readState()->key);
      CHECK(readLog(root).find("recovery postponed, the panel has the keys or a text field wants them") != std::string::npos);
      runScript("window.otomancerKeyboard(false)");
      CHECK(until(h, 10, [](const State& s) { return !s.key; }));
      CHECK(until(h, 15, [&](const State& s) { return s.recoveries == recoveries0 + 2; }));
      CHECK(drawingNow("after the keys were given back and stage 1 ran"));
      // Stage 2 cures it: a fresh panel, the same webview, the old panel off the screen.
      command("stuck 2");
      CHECK(until(h, 20, [&](const State& s) { return s.panelsMade == base->panelsMade + 1 && s.window != window0; }));
      CHECK(drawingNow("after stage 2 (a fresh panel)"));
      CHECK(readState() && readState()->panelVisible && readState()->hostWindow == base->hostWindow);
      {
        const auto s = readState();
        const int p = indexOf(s->order, s->window), w = indexOf(s->order, s->hostWindow);
        CHECK(p >= 0 && w >= 0 && p < w);  // the fresh panel is directly above the host's window, as the first one was
      }
      // Stage 3 cures it: the Plugin starts the helper again (a new process), and the page is given the state again.
      const int oldPid = readState()->pid;
      command("stuck 3");
      CHECK(until(h, 30, [&](const State& s) { return s.pid != oldPid && s.panelVisible && s.mounted && s.visibility == "visible"; }));
      CHECK(pump(h, 5, [&] { return !processExists(oldPid); }));
      pid = readState()->pid;
      CHECK(drawingNow("after stage 3 (the helper started again)"));
      // The restart is once per show: when it does not cure it either, the helper gives up and does nothing more until the next hide or show.
      command("stuck 9");
      CHECK(until(h, 20, [](const State& s) { return s.gaveUp && s.recoveries == 3; }));
      const int pidNow = readState()->pid;
      pump(h, 3.0, [] { return false; });
      CHECK(readState() && readState()->pid == pidNow && readState()->recoveries == 3 && readState()->gaveUp);  // no second restart, no fourth stage
      CHECK(readLog(root).find("asks to be restarted again in the same show: not done") != std::string::npos);
      CHECK(gui->hide(h.plugin()));
      CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
      CHECK(gui->show(h.plugin()));
      CHECK(until(h, 20, [](const State& s) { return s.recoveries > 3; }));  // a new show: it tries again
      command("stuck 0");
      CHECK(drawingNow("after the pretence ended"));
      const std::string text = readLog(root);
      for (const char* line : {"with nothing over it: recovery 1", "with nothing over it: recovery 2", "with nothing over it: recovery 3",
                               "recovery done: the Plugin is asked to restart the helper", "the helper is restarted (once per show)",
                               "window: the page was restarted"})
        CHECK(text.find(line) != std::string::npos);
    }

    // 5d. Chrome's full-screen Space (the owner's second log): the host's window is not yet on the active Space when the panel is shown, and
    // the panel ordered then stayed on the other Space, "visible" and never seen. The helper's hook leaves the host's window out of the screen's
    // list for a while: the panel must not be ordered in until the host is in it. And a panel that is visible for AppKit and missing from the
    // list while the host is there (the hook pretends it) is never taken for covered: it is helped by the stages.
    {
      auto drawingNow = [&](const std::string& when) {
        const bool up = until(h, 20, [](const State& s) { return s.panelVisible && s.occlusionVisible && s.visibility == "visible" && s.webviewInPanel; });
        const auto before = readState();
        pump(h, 1.0, [] { return false; });
        const auto after = readState();
        const bool ok = up && before && after && after->frames > before->frames + 5 && (!required || after->colours > 40);
        std::fprintf(stderr, "5d %s: %s -> %s\n", when.c_str(), ok ? "drawing" : "NOT DRAWING", after ? after->raw.c_str() : "no state");
        gEvidence += "5d " + when + (ok ? ": drawing\n" : ": NOT DRAWING\n") + (after ? after->raw : std::string()) + "\n\n";
        return ok;
      };
      CHECK(gui->hide(h.plugin()));
      CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
      command("host-off 3000");
      pump(h, 0.4, [] { return false; });
      CHECK(gui->show(h.plugin()));
      // For two seconds the host's window is not in the list: the panel is not ordered in.
      CHECK(!pump(h, 2.0, [&] { const auto s = readState(); return s && s->panelVisible; }));
      CHECK(until(h, 15, [](const State& s) { return s.panelVisible; }));  // and when the host is there, the timer orders it
      CHECK(drawingNow("the panel was shown before the host's window was on the screen"));
      {
        const auto s = readState();
        const int p = indexOf(s->order, s->window), w = indexOf(s->order, s->hostWindow);
        CHECK(p >= 0 && w >= 0 && p < w);
      }
      const int recoveries0 = readState()->recoveries;
      command("strand 1");
      CHECK(until(h, 15, [&](const State& s) { return s.recoveries == recoveries0 + 1; }));
      CHECK(drawingNow("a stranded panel, put back by stage 1"));
      CHECK(readLog(root).find("panel not on the screen's list or not on the active Space while the host's window is, for ") != std::string::npos);
      command("strand 2");
      const int panels0 = readState()->panelsMade;
      CHECK(until(h, 20, [&](const State& s) { return s.panelsMade == panels0 + 1; }));
      CHECK(drawingNow("a stranded panel, replaced by stage 2"));
      // A host whose window the list does not show for a long time (the hook: seven seconds) does not lose the panel: after three seconds it is
      // ordered above the host's window as it was before, and the log says so, once.
      CHECK(gui->hide(h.plugin()));
      CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
      command("host-off 7000");
      pump(h, 0.4, [] { return false; });
      CHECK(gui->show(h.plugin()));
      CHECK(!pump(h, 2.0, [&] { const auto s = readState(); return s && s->panelVisible; }));
      CHECK(until(h, 6, [](const State& s) { return s.panelVisible; }));
      CHECK(readLog(root).find("has not been in the screen's list for ") != std::string::npos);
      pump(h, 5.0, [] { return false; });  // until the host's window is in the list again
      CHECK(drawingNow("the host's window was out of the list for seven seconds: the panel was ordered after three"));
      // A panel that is in the list and not on the active Space (a host window on all Spaces): the reorder is done, nothing more (no fresh
      // panel, no restart of the helper), until the next hide or show.
      {
        const auto s0 = readState();
        command("offspace 1");
        CHECK(until(h, 15, [&](const State& s) { return s.recoveries == s0->recoveries + 1; }));
        pump(h, 3.5, [] { return false; });
        const auto s1 = readState();
        CHECK(s1 && s1->recoveries == s0->recoveries + 1 && s1->panelsMade == s0->panelsMade && s1->pid == s0->pid && s1->gaveUp);
        CHECK(readLog(root).find("it was reordered, and a fresh panel or a restart would not help") != std::string::npos);
        command("offspace 0");
        CHECK(gui->hide(h.plugin()));
        CHECK(until(h, 5, [](const State& s) { return !s.panelVisible; }));
        CHECK(gui->show(h.plugin()));
        CHECK(drawingNow("a panel off the active Space was only reordered"));
      }
    }

    // 6. Closing the window ends the helper; reopening starts a new one that shows the page again.
    gui->destroy(h.plugin());
    CHECK(pump(h, 5, [&] { return !processExists(pid); }));
    [host orderOut:nil];
    fs::remove(gState, ignored);
    open();
    CHECK(until(h, 60, [](const State& s) { return s.panelVisible && s.mounted && s.visibility == "visible"; }));
    const auto again = readState();
    CHECK(again && again->pid != pid);
    if (again) pid = again->pid;
    // The size the player left it at (the host resized the view, never calling set_size) is the size it opens at again.
    CHECK(gui->get_size(h.plugin(), &w, &hgt) && w == 1000 && hgt == 640);
    CHECK(again && again->frame[2] == 1000 && again->frame[3] == 640);

    // The keys. The page asks for them when a text field takes the focus (its binding `otomancerKeyboard`, called here as the page calls it): the
    // panel becomes the key window; when the field loses the focus, or the window is hidden or closed, it has them no more.
    CHECK(!again->key);
    runScript("window.otomancerKeyboard(true)");
    CHECK(until(h, 10, [](const State& s) { return s.key; }));
    pump(h, 0.5, [] { return false; });  // the Plugin hears that the panel has them
    runScript("window.otomancerKeyboard(false)");
    CHECK(until(h, 10, [](const State& s) { return !s.key; }));
    runScript("window.otomancerKeyboard(true)");
    CHECK(until(h, 10, [](const State& s) { return s.key; }));
    pump(h, 0.5, [] { return false; });
    CHECK(gui->hide(h.plugin()));  // hidden while it has them
    CHECK(until(h, 10, [](const State& s) { return !s.key && !s.panelVisible; }));
    CHECK(gui->show(h.plugin()));
    CHECK(until(h, 10, [](const State& s) { return s.panelVisible && !s.key; }));  // and it does not take them back by itself
    runScript("window.otomancerKeyboard(true)");
    CHECK(until(h, 10, [](const State& s) { return s.key; }));
    pump(h, 0.5, [] { return false; });
    gui->destroy(h.plugin());  // closed while it has them
    CHECK(pump(h, 5, [&] { return !processExists(pid); }));

    // Open and close it again and again: each time the page must show within seconds, with no click (a window that stays grey is intermittent).
    {
      std::string times;
      for (int i = 0; i < 8; ++i) {
        fs::remove(gState, ignored);
        open();
        const auto t0 = Clock::now();
        const bool ok = until(h, 30, [&](const State& s) { return s.panelVisible && s.mounted && (required ? s.colours > 40 : (s.colours < 0 || s.colours > 40)); });
        const double took = std::chrono::duration<double>(Clock::now() - t0).count();
        CHECK(ok);
        const auto s = readState();
        times += std::to_string(took) + (s ? " s (frames " + std::to_string(s->frames) + ", colours " + std::to_string(s->colours) + ")" : std::string(" s")) + "\n";
        pid = s ? s->pid : 0;
        gui->destroy(h.plugin());
        pump(h, 5, [&] { return !processExists(pid); });
      }
      std::fprintf(stderr, "seconds from opening to the page on the screen, eight times:\n%s", times.c_str());
      gEvidence += "seconds from opening to the page on the screen, eight times:\n" + times + "\n";
    }

    // Two instances, each with a helper of its own: closing one leaves the other drawing.
    {
      const fs::path stateA = root / "a.json", stateB = root / "b.json";
      Host second;
      gOther = &second;
      NSWindow* hostB = makeWindow(NSMakeRect(1100, 300, 960, 600));
      gState = stateA;
      setenv("OTOMANCER_GUI_TEST", stateA.c_str(), 1);
      open();
      gState = stateB;
      setenv("OTOMANCER_GUI_TEST", stateB.c_str(), 1);
      openOn(second, hostB);
      gState = stateA;
      CHECK(until(h, 60, [](const State& s) { return s.panelVisible && s.mounted; }));
      const int pidA = readState() ? readState()->pid : 0;
      gState = stateB;
      CHECK(until(h, 60, [](const State& s) { return s.panelVisible && s.mounted; }));
      const int pidB = readState() ? readState()->pid : 0;
      CHECK(pidA > 0 && pidB > 0 && pidA != pidB);
      gui->destroy(h.plugin());
      CHECK(pump(h, 5, [&] { return !processExists(pidA); }));
      const int framesB = readState()->frames;
      CHECK(pump(h, 5, [&] { const auto b = readState(); return b && b->panelVisible && b->frames > framesB && processExists(pidB); }));
      second.guiExt()->destroy(second.plugin());
      CHECK(pump(h, 5, [&] { return !processExists(pidB); }));
      gOther = nullptr;
      [hostB orderOut:nil];
      gState = root / "state.json";
      setenv("OTOMANCER_GUI_TEST", gState.c_str(), 1);
    }

    // A host that offers no `clap.timer-support` (Bitwig on Windows is one; whether Bitwig on macOS is, nobody knows) gets a window all the same:
    // the Plugin's own timer, on the main run loop, drives it. Nothing here fires a timer (the Host registered none, so `fireTimer` does nothing):
    // the panel, the page, the size the host gave its view, hide and show and the end of the helper all come from the Plugin's own ticks.
    {
      const fs::path stateD = root / "d.json";
      gState = stateD;
      setenv("OTOMANCER_GUI_TEST", stateD.c_str(), 1);
      Host bare;
      bare.offerTimerSupport(false);
      const clap_plugin_gui* g = bare.guiExt();
      NSWindow* hostD = makeWindow(NSMakeRect(300, 300, 960, 600));
      CHECK(g->create(bare.plugin(), CLAP_WINDOW_API_COCOA, false));
      uint32_t bw = 0, bh = 0;
      CHECK(g->get_size(bare.plugin(), &bw, &bh));
      [hostD setContentSize:NSMakeSize(bw, bh)];
      clap_window parentD = {};
      parentD.api = CLAP_WINDOW_API_COCOA;
      parentD.cocoa = (__bridge void*)[hostD contentView];
      CHECK(g->set_parent(bare.plugin(), &parentD));
      CHECK(!bare.timerRegistered());  // the Plugin asked the host for none it does not have
      [hostD makeKeyAndOrderFront:nil];
      CHECK(g->show(bare.plugin()));
      CHECK(until(bare, 60, [](const State& s) { return s.panelVisible && s.mounted && s.visibility == "visible"; }));
      const int pidD = readState() ? readState()->pid : 0;
      CHECK(pidD > 0);
      [hostD setContentSize:NSMakeSize(1000, 640)];  // the host resizes its view and says nothing: only a tick finds out
      CHECK(until(bare, 5, [](const State& s) { return s.frame[2] == 1000 && s.frame[3] == 640; }));
      CHECK(pump(bare, 5, [&] { uint32_t a = 0, b = 0; return g->get_size(bare.plugin(), &a, &b) && a == 1000 && b == 640; }));
      CHECK(g->hide(bare.plugin()));
      CHECK(until(bare, 5, [](const State& s) { return !s.panelVisible; }));
      CHECK(g->show(bare.plugin()));
      CHECK(until(bare, 5, [](const State& s) { return s.panelVisible; }));
      g->destroy(bare.plugin());
      CHECK(pump(bare, 5, [&] { return !processExists(pidD); }));
      pump(bare, 0.3, [] { return false; });  // no tick comes into the instance that is gone
      [hostD orderOut:nil];
      gState = root / "state.json";
      setenv("OTOMANCER_GUI_TEST", gState.c_str(), 1);
    }

    // The host dies with no cleanup (a crash): the helper it started does not outlive it.
    {
      const fs::path stateC = root / "c.json", pidFile = root / "c.pid";
      const std::string self = argv[0], stateArg = stateC.string(), pidArg = pidFile.string();
      char* args[] = {const_cast<char*>(self.c_str()), const_cast<char*>("--die-after-open"), const_cast<char*>(stateArg.c_str()), const_cast<char*>(pidArg.c_str()), nullptr};
      pid_t child = 0;
      CHECK(posix_spawn(&child, self.c_str(), nullptr, nullptr, args, environ) == 0);
      int status = 0;
      waitpid(child, &status, 0);
      CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 9);  // it ended on purpose, after opening
      std::ifstream in(pidFile);
      int orphan = 0;
      in >> orphan;
      CHECK(orphan > 0);
      CHECK(pump(h, 15, [&] { return !processExists(orphan); }));
    }

    // A helper that is stuck (its main thread blocked, as it would be by a bug in WebKit or a dialog nobody can answer) is ended by the Plugin,
    // and the window is empty: a frozen panel does not stay over the DAW. (A helper with a file dialog open still answers: macos_image_test.mm
    // holds the dialog open for longer than the limit.)
    {
      setenv("OTOMANCER_HELPER_HANG_SECONDS", "5", 1);
      setenv("OTOMANCER_GUI_TEST_HANG_AFTER_MS", "2000", 1);
      fs::remove(gState, ignored);
      open();
      CHECK(until(h, 60, [](const State& s) { return s.panelVisible; }));
      const int stuck = readState() ? readState()->pid : 0;
      CHECK(pump(h, 40, [&] { return !processExists(stuck); }));
      std::ifstream l(root / "log" / "ui.log");
      std::stringstream t;
      t << l.rdbuf();
      CHECK(t.str().find("it is stuck, and is ended") != std::string::npos);
      gui->destroy(h.plugin());
      unsetenv("OTOMANCER_HELPER_HANG_SECONDS");
      unsetenv("OTOMANCER_GUI_TEST_HANG_AFTER_MS");
    }


    // The panel follows the host's window while it is moved, with the least lag the helper can give (ticket #41). Measured twice with the helper
    // that reads the host's window itself and twice with it switched off (the test build's switch: the panel then moves by the Plugin's frames
    // alone, as it did), pooled, and both are written to the evidence. Only what must hold is checked: the panel ends on the window both ways, and
    // the new way is not behind the old by more than a tick; the numbers are for people to read (a loaded CI machine is not a stopwatch).
    {
      Lag runs[2];
      for (int round = 0; round < 2; ++round) {
        for (int mode = 0; mode < 2; ++mode) {  // 0: the helper follows the window itself, 1: switched off
          if (mode == 1) setenv("OTOMANCER_GUI_TEST_NO_FOLLOW", "1", 1); else unsetenv("OTOMANCER_GUI_TEST_NO_FOLLOW");
          fs::remove(gState, ignored);
          [host setFrameOrigin:NSMakePoint(20, 300)];
          open();
          CHECK(until(h, 60, [](const State& s) { return s.panelVisible && s.mounted; }));
          const auto up = readState();
          CHECK(up.has_value());
          if (!up) return 1;
          command("quiet 1");  // the helper's own sampling (pixel capture, ten times a second) would hold its main thread during the move
          pump(h, 1.0, [] { return false; });
          const Lag lag = measureLag(h, host, up->window);
          command("quiet 0");
          CHECK(lag.ms.size() > 30);
          CHECK(lag.finalError <= 2.0);  // the panel ends on the window, whichever way it followed
          gEvidence += std::string("trace (ms since the move began : host x : panel x minus its offset), ") + (mode == 1 ? "following off" : "following on") + ":" + lag.trace + "\n\n";
          runs[mode].px.insert(runs[mode].px.end(), lag.px.begin(), lag.px.end());
          runs[mode].ms.insert(runs[mode].ms.end(), lag.ms.begin(), lag.ms.end());
          runs[mode].finalError = std::max(runs[mode].finalError == 1e9 ? 0.0 : runs[mode].finalError, lag.finalError);
          gui->destroy(h.plugin());
          CHECK(pump(h, 15, [&] { return !processExists(up->pid); }));
        }
      }
      unsetenv("OTOMANCER_GUI_TEST_NO_FOLLOW");
      const std::string after = describe("the helper reads the host's window itself", runs[0]), before = describe("the Plugin's frames alone (as before)", runs[1]);
      std::fprintf(stderr, "lag while the host's window moves (about 375 points a second, 100 steps, synthetic moves, 2 runs each):\n  %s\n  %s\n", before.c_str(), after.c_str());
      gEvidence += "lag while the host's window is moved in 100 steps of 6 points every 16 ms (synthetic moves, 2 runs each, pooled):\n  " + before + "\n  " + after + "\n\n";
      CHECK(percentile(runs[0].ms, 0.95) <= percentile(runs[1].ms, 0.95) + 16.0);
    }

    // The window's log says what happened, for the owner.
    std::ifstream logFile(root / "log" / "ui.log");
    std::stringstream log;
    log << logFile.rdbuf();
    CHECK(log.str().find("helper started") != std::string::npos);
    // The log answers whether a host offers timers and which timer drove the window (the owner's question about Bitwig on macOS).
    CHECK(log.str().find("host get_extension id=clap.timer-support offered=yes") != std::string::npos);
    CHECK(log.str().find("host get_extension id=clap.timer-support offered=no") != std::string::npos);
    CHECK(log.str().find("host timer register_timer period=16ms -> 1") != std::string::npos);
    CHECK(log.str().find("timer: the host offers none, the Plugin's own timer drives the window period=16ms") != std::string::npos);
    CHECK(log.str().find("own timer: started period=16ms") != std::string::npos);
    CHECK(log.str().find("timer: first tick source=own") != std::string::npos);
    CHECK(log.str().find("timer: own timer stopped") != std::string::npos);
    CHECK(log.str().find("own timer: stopped") != std::string::npos);
    CHECK(log.str().find("first frame") != std::string::npos);
    // What the owner's next log shows if the window is grey after switching back: each occlusion change of the panel, and the order of the
    // windows around the host's and the panel's on each show (numbers, owner process and layer only).
    CHECK(log.str().find("helper on the show: host window ") != std::string::npos);
    CHECK(log.str().find("helper 300 ms after the show: host window ") != std::string::npos);
    CHECK(log.str().find("front to back (window/pid/layer, H host, P panel):") != std::string::npos);
    CHECK(log.str().find("helper panel occlusion: occluded (wanted=1 key=0): host window ") != std::string::npos);
    CHECK(log.str().find("helper panel occlusion: visible (wanted=1 key=0): host window ") != std::string::npos);
    CHECK(log.str().find("panel occluded and covered by windows in front of it: left alone") != std::string::npos);
    CHECK(log.str().find("shown (not key)") != std::string::npos);
    CHECK(log.str().find("a text field has the focus: the panel is key: yes") != std::string::npos);
    CHECK(log.str().find("keys given back to the host window (a text field lost the focus)") != std::string::npos);
    CHECK(log.str().find("keys given back to the host window (the window was hidden)") != std::string::npos);
    CHECK(log.str().find("keys given back to the host window (the window closed)") != std::string::npos);
    CHECK(log.str().find("1.2 s after the show: page {\"visibility\":\"visible\",\"frames\":") != std::string::npos);
    CHECK(log.str().find("4.2 s after the show: page {\"visibility\":\"visible\"") != std::string::npos);
    CHECK(log.str().find("webview is in the panel") != std::string::npos && log.str().find("webview is NOT in the panel") == std::string::npos);
    std::fprintf(stderr, "---- ui.log ----\n%s\n", log.str().c_str());
    gEvidence += "ui.log:\n" + log.str();
    fs::remove_all(root, ignored);
  }
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("macos window test passed");
  return 0;
}
