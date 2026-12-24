// A small CLAP host for the CI runner (macOS, with a window server): loads one .clap bundle the way a DAW does, opens the window in
// a real NSWindow, and checks through the spike's own log what happened in the page: the page loaded, the window follows a resize,
// two instances at once, closing and reopening, a fetch POST with a streamed answer, the Keychain, and (helper model) that the helper
// started and is gone after the window closed. Every failure exits non-zero; nothing is skipped.
//   host_test <bundle.clap> <clap id> <in-process|helper>
// The local stream server (stream-server.mjs) must be listening on 127.0.0.1:8787.
#import <Cocoa/Cocoa.h>

#include <clap/clap.h>
#include <dlfcn.h>
#include <pwd.h>
#include <signal.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <sstream>
#include <string>
#include <vector>

#include "protocol.h"

static int failures = 0;
#define CHECK(c, what) do { if (!(c)) { std::fprintf(stderr, "FAIL: %s  [%s]\n", what, #c); ++failures; } else std::fprintf(stderr, "ok:   %s\n", what); } while (0)

static std::string logPathNow() { return wkspike::logPath(getpwuid(getuid())->pw_dir); }
static std::string readLog() { std::ifstream f(logPathNow()); std::stringstream s; s << f.rdbuf(); return s.str(); }
static int countOf(const std::string& hay, const std::string& needle) {
  int n = 0;
  for (size_t at = hay.find(needle); at != std::string::npos; at = hay.find(needle, at + 1)) ++n;
  return n;
}

// Runs the application's event loop (windows, timers, the webview's work) until the condition holds; false after the time.
static bool pumpUntil(double seconds, const std::function<bool()>& done) {
  NSDate* end = [NSDate dateWithTimeIntervalSinceNow:seconds];
  while ([end timeIntervalSinceNow] > 0) {
    if (done()) return true;
    NSEvent* e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.05] inMode:NSDefaultRunLoopMode dequeue:YES];
    if (e) [NSApp sendEvent:e];
  }
  return done();
}
static bool logHas(const std::string& s, int atLeast = 1) { return countOf(readLog(), s) >= atLeast; }

static const clap_host hostInfo = {CLAP_VERSION, nullptr, "wkspike host_test", "ci", "https://otomancer.app", "0.0.1",
                                   [](const clap_host*, const char*) -> const void* { return nullptr; }, [](const clap_host*) {}, [](const clap_host*) {}, [](const clap_host*) {}};

struct Open {
  const clap_plugin* plugin = nullptr;
  const clap_plugin_gui* gui = nullptr;
  NSWindow* window = nil;
};

static bool openWindow(Open& o, const clap_plugin_factory* factory, const char* id, NSRect frame) {
  if (!o.plugin) {
    o.plugin = factory->create_plugin(factory, &hostInfo, id);
    if (!o.plugin || !o.plugin->init(o.plugin)) return false;
    o.gui = static_cast<const clap_plugin_gui*>(o.plugin->get_extension(o.plugin, CLAP_EXT_GUI));
    if (!o.gui) return false;
  }
  if (!o.gui->is_api_supported(o.plugin, CLAP_WINDOW_API_COCOA, false)) return false;
  if (!o.gui->create(o.plugin, CLAP_WINDOW_API_COCOA, false)) return false;
  uint32_t w = 0, h = 0;
  o.gui->get_size(o.plugin, &w, &h);
  if (!o.window) {
    o.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(frame.origin.x, frame.origin.y, w, h)
                                           styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable
                                             backing:NSBackingStoreBuffered defer:NO];
    [o.window setReleasedWhenClosed:NO];
  }
  clap_window parent = {CLAP_WINDOW_API_COCOA, {}};
  parent.cocoa = (__bridge void*)[o.window contentView];
  if (!o.gui->set_parent(o.plugin, &parent)) return false;
  o.gui->set_size(o.plugin, w, h);
  o.gui->show(o.plugin);
  [o.window makeKeyAndOrderFront:nil];
  return true;
}

static void resize(Open& o, uint32_t w, uint32_t h) {
  [o.window setContentSize:NSMakeSize(w, h)];  // the host's own layout, then the call a host makes
  o.gui->set_size(o.plugin, w, h);
}

int main(int argc, char** argv) {
  if (argc != 4) { std::fprintf(stderr, "usage: host_test <bundle.clap> <clap id> <in-process|helper>\n"); return 2; }
  const std::string bundlePath = argv[1], id = argv[2];
  const bool helperModel = std::strcmp(argv[3], "helper") == 0;
  setenv("WKSPIKE_SELFTEST", "1", 1);  // the page runs the Keychain and fetch checks by itself
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp finishLaunching];
    [NSApp activateIgnoringOtherApps:YES];
    CHECK([[NSScreen screens] count] > 0, "the runner has a window server with a screen");
    std::fprintf(stderr, "the application is active: %s\n", [NSApp isActive] ? "yes" : "no");
    std::remove(logPathNow().c_str());

    NSBundle* bundle = [NSBundle bundleWithPath:[NSString stringWithUTF8String:bundlePath.c_str()]];
    CHECK(bundle != nil && [bundle executablePath] != nil, "the .clap is a bundle with an executable");
    if (!bundle || ![bundle executablePath]) return 1;
    void* lib = dlopen([[bundle executablePath] UTF8String], RTLD_NOW | RTLD_LOCAL);
    CHECK(lib != nullptr, "dlopen loads the plugin");
    if (!lib) { std::fprintf(stderr, "%s\n", dlerror()); return 1; }
    auto* entry = static_cast<const clap_plugin_entry*>(dlsym(lib, "clap_entry"));
    CHECK(entry != nullptr && entry->init(bundlePath.c_str()), "clap_entry initialises");
    if (!entry) return 1;
    auto* factory = static_cast<const clap_plugin_factory*>(entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
    CHECK(factory && factory->get_plugin_count(factory) == 1 && id == factory->get_plugin_descriptor(factory, 0)->id, "the factory offers the one plugin");
    if (!factory) return 1;

    // Instance 1: opens, the page loads, a streamed fetch POST and the Keychain work from the page.
    Open a, b;
    CHECK(openWindow(a, factory, id.c_str(), NSMakeRect(100, 300, 0, 0)), "instance 1: the window opens");
    CHECK(pumpUntil(30, [] { return logHas("page[1]: loaded"); }), "instance 1: the page loaded and its bindings work");
    CHECK(pumpUntil(40, [] { return logHas("page[1]: selftest stream: status 200 chunks 4"); }), "instance 1: fetch POST streams 4 chunks from the page");
    {
      const std::string log = readLog();
      const size_t at = log.find("page[1]: selftest stream: status 200 chunks 4 spread ");
      const long spread = at == std::string::npos ? -1 : std::atol(log.c_str() + at + std::strlen("page[1]: selftest stream: status 200 chunks 4 spread "));
      CHECK(spread >= 2000, "instance 1: the chunks arrived spread over time (streamed, not buffered)");
    }
    pumpUntil(30, [] { return logHas("page[1]: selftest keychain write-dp"); });
    CHECK(logHas("keychain write: OSStatus 0") && logHas("keychain read: OSStatus 0") && logHas("keychain delete: OSStatus 0"),
          "instance 1: the Keychain test value is written, read and deleted from the page");
    CHECK(logHas("keychain write-dp: OSStatus"), "instance 1: the data-protection keychain call was answered (its status is only recorded)");

    // The window follows a resize.
    resize(a, 820, 600);
    CHECK(pumpUntil(15, [] { return logHas("page[1]: size 820x600"); }), "instance 1: the page follows a resize to 820x600");

    // Two instances at once; then the first is closed and the second is still alive.
    CHECK(openWindow(b, factory, id.c_str(), NSMakeRect(1000, 300, 0, 0)), "instance 2: the window opens beside the first");
    CHECK(pumpUntil(30, [] { return logHas("page[2]: loaded"); }), "instance 2: the page loaded");
    a.gui->destroy(a.plugin);
    [a.window orderOut:nil];
    a.plugin->destroy(a.plugin);
    a = Open();
    resize(b, 700, 520);
    CHECK(pumpUntil(15, [] { return logHas("page[2]: size 700x520"); }), "instance 2: still alive and following resizes after instance 1 closed");

    // Close and reopen the same instance.
    b.gui->destroy(b.plugin);
    CHECK(openWindow(b, factory, id.c_str(), NSMakeRect(1000, 300, 0, 0)), "instance 2: the window reopens");
    CHECK(pumpUntil(30, [] { return logHas("page[2]: loaded", 2); }), "instance 2: the page loads again after reopening");
    b.gui->destroy(b.plugin);
    b.plugin->destroy(b.plugin);
    [b.window orderOut:nil];
    pumpUntil(1, [] { return false; });
    entry->deinit();

    const std::string log = readLog();
    CHECK(log.find("CANARY-KEY-NOT-FOR-THE-LOG") == std::string::npos, "a key sent by the page is nowhere in the log");
    CHECK(log.find("plugin loaded") != std::string::npos, "the plugin logged its loading");
    if (helperModel) {
      const int started = countOf(log, "plugin: started the helper");
      CHECK(started >= 3, "helper model: one helper process per open window (three opened)");
      CHECK(countOf(log, "plugin: the helper pid") >= started && countOf(log, " exited: exit code 0") >= started, "helper model: every helper exited cleanly when its window closed");
      CHECK(log.find("killed by signal") == std::string::npos && log.find("did not end") == std::string::npos, "helper model: no helper crashed or had to be killed");
      CHECK(log.find("helper: first frame") != std::string::npos, "helper model: the helper placed its panel over the host's view");
      // No helper left behind.
      std::string line;
      std::istringstream in(log);
      bool left = false;
      while (std::getline(in, line)) {
        const size_t at = line.find("plugin: started the helper ");
        if (at == std::string::npos) continue;
        const size_t pidAt = line.rfind("pid ");
        const pid_t pid = static_cast<pid_t>(std::atoi(line.c_str() + pidAt + 4));
        if (pid > 0 && kill(pid, 0) == 0) { std::fprintf(stderr, "helper pid %d is still running\n", pid); left = true; }
      }
      CHECK(!left, "helper model: no helper process is left after the windows closed");
    }
  }
  std::fprintf(stderr, "---- the log (%s) ----\n", logPathNow().c_str());
  std::fprintf(stderr, "%s", readLog().c_str());
  std::fprintf(stderr, "%s\n", failures == 0 ? "ALL OK" : "FAILED");
  return failures == 0 ? 0 : 1;
}
