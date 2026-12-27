// The Plugin window's helper process on macOS (docs/plugin-window.md, macOS; ADR 0006): the webview lives here, in a borderless panel that
// is kept directly above the Plugin host's window, over the host's view. macOS has no way to put one process's view inside another's.
// Usage: otomancer-ui-helper --host-pid PID --size W H
// Standard input and output are one socket to the Plugin (macos_window.mm), one line per message. In: a line that starts with `{` is for the
// page (it reaches `window.otomancerReceive`), "frame X Y W H WINDOW LEVEL" says where the host's view is on the screen, "show", "hide". Out:
// the page's lines, and "release-keys" when a text field lost the focus and the panel has the keys. End of input (the Plugin closed, or the
// host died) quits, and a helper whose main thread is stuck is ended by force two seconds later: it never outlives its Plugin.
//
// The panel is a non-activating panel: a click on it never makes this program the active application, so the Plugin host stays active and
// keeps the keys. The panel can become key only while a text field of the page has focus (`otomancerKeyboard`); everywhere else the keys
// stay with the Plugin host, which is what lets the space bar start the DAW.
#import <AppKit/AppKit.h>

#include <dlfcn.h>
#include <signal.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "panel_protocol.h"
#include "ui_assets.h"
#include "ui_log.h"

using otomancer::uiLog;

// Whether the panel may be the key window: only while a text field of the page has the focus.
static bool gKeysWanted = false;

@interface OtomancerPanel : NSPanel
@end
@implementation OtomancerPanel
- (BOOL)canBecomeKeyWindow { return gKeysWanted; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

namespace {

NSPanel* gPanel = nil;
std::unique_ptr<choc::ui::WebView> gView;
int gHostWindow = 0;
bool gWanted = false;  // the Plugin asked for "show"
bool gPlaced = false;  // a frame has arrived
pid_t gHostPid = 0;

NSView* pageView() { return gView ? (__bridge NSView*)gView->getViewHandle() : nil; }

void writeLine(const std::string& line) {
  size_t done = 0;
  while (done < line.size()) {
    const ssize_t n = write(1, line.data() + done, line.size() - done);
    if (n > 0) done += static_cast<size_t>(n);
    else if (!(n < 0 && errno == EINTR)) return;  // the Plugin is gone
  }
}

void quit(const char* why) {
  uiLog("helper", std::string("ending (") + why + ")");
  if (gPanel) [gPanel orderOut:nil];
  gView.reset();
  std::exit(0);
}

// The screen's windows, front to back.
std::vector<int> screenOrder() {
  std::vector<int> order;
  CFArrayRef info = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
  if (!info) return order;
  for (CFIndex i = 0; i < CFArrayGetCount(info); ++i) {
    auto entry = static_cast<CFDictionaryRef>(CFArrayGetValueAtIndex(info, i));
    int number = 0;
    auto value = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowNumber));
    if (value && CFNumberGetValue(value, kCFNumberIntType, &number)) order.push_back(number);
  }
  CFRelease(info);
  return order;
}

// Directly above the host's window, in the host's level: a dialog of the host stays above the panel, and another program's window that is in
// front of the host's window is in front of the panel.
void orderAboveHost() {
  if (!gPlaced || !gWanted || gHostWindow == 0) return;
  [gPanel orderWindow:NSWindowAbove relativeTo:gHostWindow];
}

// After the first show, what WebKit and the system think of the panel: the evidence for a window that stays grey, from what needs no
// permission. The page's animation frames are counted for one second from `startFrameCount`; WebKit draws none for a page it takes to be
// hidden. `report` says them with the page's visibility, the panel's state, and whether the webview fills the panel (it is its content view).
void startFrameCount() {
  if (!gView) return;
  gView->evaluateJavascript(
      "window.__otomancerCount = 0; (function () { const stop = performance.now() + 1000; (function tick() { window.__otomancerCount++; "
      "if (performance.now() < stop) requestAnimationFrame(tick); })(); })();");
}
void report(const char* when) {
  if (!gView || !gWanted) return;
  gView->evaluateJavascript("JSON.stringify({ visibility: document.visibilityState, frames: window.__otomancerCount || 0 })",
                            [when](const std::string&, const choc::value::ValueView& result) {
    NSView* page = pageView();
    const NSRect content = [[gPanel contentView] bounds], view = page ? [page frame] : NSZeroRect;
    uiLog("helper", std::string(when) + " after the show: page " + (result.isString() ? std::string(result.getString()) : std::string("?")) +
                        ", panel visible=" + ([gPanel isVisible] ? "1" : "0") + " occluded=" + (([gPanel occlusionState] & NSWindowOcclusionStateVisible) ? "0" : "1") +
                        " key=" + ([gPanel isKeyWindow] ? "1" : "0") + ", webview " + std::to_string(static_cast<int>(view.size.width)) + "x" +
                        std::to_string(static_cast<int>(view.size.height)) + " in panel content " + std::to_string(static_cast<int>(content.size.width)) + "x" +
                        std::to_string(static_cast<int>(content.size.height)) + (page && [page window] == gPanel ? ", webview is in the panel" : ", webview is NOT in the panel"));
  });
}

void apply(const std::string& line) {
  if (!line.empty() && line.front() == '{') {
    if (gView)
      gView->evaluateJavascript("window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");");
    return;
  }
  if (const auto frame = otomancer::panel::parseFrame(line)) {
    const NSRect rect = NSMakeRect(frame->x, frame->y, frame->width, frame->height);
    if (!NSEqualRects(rect, [gPanel frame])) [gPanel setFrame:rect display:YES];
    if (static_cast<int>([gPanel level]) != frame->level) [gPanel setLevel:frame->level];
    if (!gPlaced) uiLog("helper", "first frame " + std::to_string(frame->x) + "," + std::to_string(frame->y) + " " + std::to_string(frame->width) + "x" +
                                      std::to_string(frame->height) + " over host window " + std::to_string(frame->window) + ", level " + std::to_string(frame->level));
    gPlaced = true;
    gHostWindow = frame->window;
    orderAboveHost();
  } else if (line == "show") {
    const bool first = !gWanted;
    gWanted = true;
    orderAboveHost();  // shown, not made key: the keys stay with the Plugin host
    if (first && gPlaced) {
      uiLog("helper", "shown (not key)");
      startFrameCount();
#ifdef OTOMANCER_GUI_TEST_HOOK
      // Test hook: where OTOMANCER_GUI_TEST_HANG_AFTER_MS is set, the main thread blocks that long after the first show, as a stuck helper does.
      if (const char* hang = std::getenv("OTOMANCER_GUI_TEST_HANG_AFTER_MS"))
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, std::atoi(hang) * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ sleep(120); });
#endif
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 1200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ report("1.2 s"); });
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 3000 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ startFrameCount(); });
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 4200 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ report("4.2 s"); });
    }
  } else if (line == "hide") {
    if (gWanted) uiLog("helper", "hidden");
    gWanted = false;
    // Hidden, the panel has no business with the keys: it stops being one that may take them, and if it has them they go back.
    gKeysWanted = false;
    const bool hadKeys = [gPanel isKeyWindow];
    [gPanel orderOut:nil];
    if (hadKeys) writeLine("release-keys\n");
  }
}

// A text field of the page has the focus (or lost it). The panel takes the keys only for a text field, and hands them back when it ends.
void wantKeys(bool typing) {
  gKeysWanted = typing;
  if (typing) {
    if (![gPanel isKeyWindow]) {
      [gPanel makeKeyWindow];
      uiLog("helper", std::string("a text field has the focus: the panel is key: ") + ([gPanel isKeyWindow] ? "yes" : "no"));
    }
    if ([gPanel isKeyWindow]) writeLine("keys 1\n");  // so that the Plugin gives them back if it hides or closes the window meanwhile
    if (NSView* v = pageView()) [gPanel makeFirstResponder:v];
  } else if ([gPanel isKeyWindow]) {
    // The Plugin gives the keys to the host's window, but a host that is not the active application (a plug-in process of its own) may not take
    // them, and a window does not resign by being asked: taking the panel off the screen and putting it back, now that it may not be key,
    // is what makes it let go.
    writeLine("release-keys\n");
    [gPanel orderOut:nil];
    orderAboveHost();
  }
}

#ifdef OTOMANCER_GUI_TEST_HOOK
// Test hook (plugin/tests/macos_window_test.mm). Compiled only into the test build of this helper (otomancer_ui_helper_gui_test): the one that
// ships has none of it, which `plugin_no_gui_hook` checks. Where OTOMANCER_GUI_TEST names a file: about every 100 ms, what the panel and the
// page are, written there (its own file, renamed into place), so that a test sees what a user would, with no interaction: whether the panel is
// on the screen, key, where, whether WebKit thinks the page is visible and draws frames, and how many colours the window really shows
// (a window that stays grey shows two). The hook only reads; nothing comes back from the file.
// How many colours the window `number` shows, as the system composes it (-1: it could not be captured), and the colour of its middle.
int distinctColours(int number, std::string* middle) {
  using Create = CGImageRef (*)(CGRect, CGWindowListOption, CGWindowID, CGWindowImageOption);
  // Looked up, not called: the SDK of macOS 15 no longer declares it, and a program may still capture its own window with it.
  static Create create = reinterpret_cast<Create>(dlsym(RTLD_DEFAULT, "CGWindowListCreateImage"));
  if (!create) return -1;
  CGImageRef image = create(CGRectNull, kCGWindowListOptionIncludingWindow, static_cast<CGWindowID>(number), kCGWindowImageBoundsIgnoreFraming);
  if (!image) return -1;
  const size_t w = CGImageGetWidth(image), h = CGImageGetHeight(image);
  int count = 0;
  if (w > 0 && h > 0) {
    std::vector<uint8_t> pixels(w * h * 4);
    CGColorSpaceRef space = CGColorSpaceCreateDeviceRGB();
    CGContextRef context = CGBitmapContextCreate(pixels.data(), w, h, 8, w * 4, space, kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGContextDrawImage(context, CGRectMake(0, 0, static_cast<CGFloat>(w), static_cast<CGFloat>(h)), image);
    std::set<uint32_t> colours;
    for (size_t y = 0; y < h; y += std::max<size_t>(1, h / 60))
      for (size_t x = 0; x < w; x += std::max<size_t>(1, w / 100)) {
        const uint8_t* p = &pixels[(y * w + x) * 4];
        colours.insert((static_cast<uint32_t>(p[0] >> 3) << 10) | (static_cast<uint32_t>(p[1] >> 3) << 5) | (p[2] >> 3));
      }
    count = static_cast<int>(colours.size());
    if (middle) {
      const uint8_t* m = &pixels[((h / 2) * w + w / 2) * 4];
      *middle = std::to_string(w) + "x" + std::to_string(h) + " middle rgba " + std::to_string(m[0]) + "," + std::to_string(m[1]) + "," + std::to_string(m[2]) + "," + std::to_string(m[3]);
    }
    CGContextRelease(context);
    CGColorSpaceRelease(space);
  }
  CGImageRelease(image);
  return count;
}

// A control for the capture itself: a small window of this process with two colours in it, which must read as two.
NSWindow* gControl = nil;
int controlColours() {
  if (!gControl) {
    gControl = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 80, 80) styleMask:NSWindowStyleMaskBorderless backing:NSBackingStoreBuffered defer:NO];
    NSView* root = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 80, 80)];
    [root setWantsLayer:YES];
    [[root layer] setBackgroundColor:[[NSColor redColor] CGColor]];
    NSView* inner = [[NSView alloc] initWithFrame:NSMakeRect(20, 20, 40, 40)];
    [inner setWantsLayer:YES];
    [[inner layer] setBackgroundColor:[[NSColor blueColor] CGColor]];
    [root addSubview:inner];
    [gControl setContentView:root];
    [gControl setLevel:NSStatusWindowLevel];
    [gControl orderFrontRegardless];
  }
  return distinctColours(static_cast<int>([gControl windowNumber]), nullptr);
}

// A script for the page, from the test: the file OTOMANCER_GUI_TEST names with ".js" added, run once and removed (the test calls the page's own
// bindings with it, as the page does when a text field takes the focus).
void runTestScript() {
  const char* file = std::getenv("OTOMANCER_GUI_TEST");
  if (!file || !*file || !gView) return;
  const std::string path = std::string(file) + ".js";
  if (FILE* in = std::fopen(path.c_str(), "rb")) {
    std::string script;
    char buffer[4096];
    size_t n;
    while ((n = std::fread(buffer, 1, sizeof buffer, in)) > 0) script.append(buffer, n);
    std::fclose(in);
    std::remove(path.c_str());
    gView->evaluateJavascript(script);
  }
}

void sampleState() {
  const char* file = std::getenv("OTOMANCER_GUI_TEST");
  if (!file || !*file || !gView) return;
  const std::string path = file;
  const NSRect f = [gPanel frame];
  std::string middle;
  const int colours = distinctColours(static_cast<int>([gPanel windowNumber]), &middle);
  const int control = controlColours();
  std::string order = "[";
  for (int n : screenOrder()) order += std::to_string(n) + ",";
  if (order.size() > 1) order.pop_back();
  order += "]";
  const std::string native = std::string("\"pid\":") + std::to_string(getpid()) + ",\"panelVisible\":" + ([gPanel isVisible] ? "true" : "false") +
                             ",\"occlusionVisible\":" + (([gPanel occlusionState] & NSWindowOcclusionStateVisible) ? "true" : "false") +
                             ",\"key\":" + ([gPanel isKeyWindow] ? "true" : "false") + ",\"appActive\":" + ([NSApp isActive] ? "true" : "false") +
                             ",\"level\":" + std::to_string(static_cast<int>([gPanel level])) + ",\"window\":" + std::to_string([gPanel windowNumber]) +
                             ",\"hostWindow\":" + std::to_string(gHostWindow) + ",\"frame\":[" + std::to_string(static_cast<int>(f.origin.x)) + "," +
                             std::to_string(static_cast<int>(f.origin.y)) + "," + std::to_string(static_cast<int>(f.size.width)) + "," +
                             std::to_string(static_cast<int>(f.size.height)) + "],\"order\":" + order + ",\"colours\":" + std::to_string(colours) +
                             ",\"middle\":\"" + middle + "\",\"controlColours\":" + std::to_string(control);
  gView->evaluateJavascript(
      "JSON.stringify({visibility: document.visibilityState, frames: window.__otomancerFrames || 0, mounted: !!(document.getElementById('app') && "
      "document.getElementById('app').childElementCount), width: innerWidth, height: innerHeight})",
      [path, native](const std::string&, const choc::value::ValueView& result) {
        const std::string page = result.isString() ? std::string(result.getString()) : std::string("null");
        const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
        const std::string json = "{" + native + ",\"page\":" + page + ",\"at\":" + std::to_string(now) + "}";
        const std::string temporary = path + ".tmp";
        if (FILE* out = std::fopen(temporary.c_str(), "wb")) {
          std::fwrite(json.data(), 1, json.size(), out);
          std::fclose(out);
          std::rename(temporary.c_str(), path.c_str());
        }
      });
}
#endif

}  // namespace

int main(int argc, char** argv) {
  signal(SIGPIPE, SIG_IGN);
  pid_t& hostPid = gHostPid;
  int width = 960, height = 600;
  for (int i = 1; i < argc; ++i) {
    if (!std::strcmp(argv[i], "--host-pid") && i + 1 < argc) hostPid = static_cast<pid_t>(std::atoi(argv[++i]));
    else if (!std::strcmp(argv[i], "--size") && i + 2 < argc) { width = std::atoi(argv[i + 1]); height = std::atoi(argv[i + 2]); i += 2; }
  }
  @autoreleasepool {
    uiLog("helper", "started for host pid " + std::to_string(hostPid));
    NSApplication* app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];  // no Dock icon, no menu bar

    choc::ui::WebView::Options options;
    options.acceptsFirstMouseClick = true;  // the panel is never the key window until a text field is clicked: the first click is a click
    options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
      const std::string clean = path.substr(0, path.find_first_of("?#"));
      const otomancer::UiAsset* asset = otomancer::uiAsset(clean.c_str());
      if (!asset) return std::nullopt;
      return choc::ui::WebView::Options::Resource(std::string_view(reinterpret_cast<const char*>(asset->data), asset->size), asset->mime);
    };
    gView = std::make_unique<choc::ui::WebView>(options);
    if (!gView->loadedOK() || !pageView()) {
      uiLog("helper", "the webview did not come up");
      return 3;
    }
    gView->bind("otomancerSend", [](const choc::value::ValueView& args) -> choc::value::Value {
      if (args.size() == 1 && args[0].isString()) {
        const std::string line(args[0].getString());
        if (!line.empty() && line.front() == '{') writeLine(line + '\n');  // only the page's messages: it cannot speak as the helper
      }
      return {};
    });
    gView->bind("otomancerKeyboard", [](const choc::value::ValueView& args) -> choc::value::Value {
      if (args.size() == 1 && args[0].isBool()) wantKeys(args[0].getBool());
      return {};
    });
    // A click anywhere that is not a text field: if the panel has the keys, they are the Plugin host's again.
    gView->bind("otomancerKeyboardRelease", [](const choc::value::ValueView&) -> choc::value::Value {
      if ([gPanel isKeyWindow]) wantKeys(false);
      return {};
    });
#ifdef OTOMANCER_GUI_TEST_HOOK
    // How many animation frames WebKit has drawn: it draws none for a page it believes is hidden.
    gView->addInitScript("window.__otomancerFrames = 0; (function tick() { window.__otomancerFrames++; requestAnimationFrame(tick); })();");
#endif

    gPanel = [[OtomancerPanel alloc] initWithContentRect:NSMakeRect(100, 100, width, height)
                                               styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                 backing:NSBackingStoreBuffered
                                                   defer:NO];
    [gPanel setReleasedWhenClosed:NO];
    [gPanel setHidesOnDeactivate:NO];
    [gPanel setOpaque:YES];
    [gPanel setHasShadow:NO];
    [gPanel setCollectionBehavior:NSWindowCollectionBehaviorFullScreenAuxiliary];
    [gPanel setContentView:pageView()];

    // stdin: one command per line, read on a thread of its own and applied on the main thread. If the main thread does not end the process
    // within two seconds of "end of input" (it is blocked), it is ended anyway.
    std::thread([] {
      std::string pending;
      char buffer[65536];
      ssize_t n;
      while ((n = read(0, buffer, sizeof buffer)) > 0 || (n < 0 && errno == EINTR)) {
        if (n < 0) continue;
        pending.append(buffer, static_cast<size_t>(n));
        for (size_t newline; (newline = pending.find('\n')) != std::string::npos;) {
          std::string line = pending.substr(0, newline);
          pending.erase(0, newline + 1);
          dispatch_async(dispatch_get_main_queue(), ^{ apply(line); });
        }
      }
      std::thread([] {
        std::this_thread::sleep_for(std::chrono::seconds(2));
        _exit(4);
      }).detach();
      dispatch_async(dispatch_get_main_queue(), ^{ quit("the Plugin closed the channel"); });
    }).detach();

    // A covered window of a background program is napped by the system: its page would stop. Not for this one.
    static id activity = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiated reason:@"Otomancer window"];
    (void)activity;

    // The panel is put back above the host's window when that one was brought to the front: five times a second is quick enough, and the
    // screen's window list is not asked for more often than that.
    [NSTimer scheduledTimerWithTimeInterval:0.2 repeats:YES block:^(NSTimer*) {
      if (!gPlaced || !gWanted || gHostWindow == 0) return;
      if (![gPanel isVisible] || otomancer::panel::panelNeedsReorder(screenOrder(), gHostWindow, static_cast<int>([gPanel windowNumber]))) orderAboveHost();
    }];
    // The heartbeat: once a second, from the main thread, in every run loop mode (a dialog's modal loop included, which is not a hang). The Plugin
    // ends a helper that has been silent for long.
    NSTimer* beat = [NSTimer timerWithTimeInterval:1.0 repeats:YES block:^(NSTimer*) { writeLine("alive\n"); }];
    [[NSRunLoop mainRunLoop] addTimer:beat forMode:NSRunLoopCommonModes];
    // A second way to know that the Plugin host is gone, besides the end of input: the host's process does not exist any more.
    NSTimer* watch = [NSTimer timerWithTimeInterval:1.0 repeats:YES block:^(NSTimer*) {
      if (gHostPid > 0 && kill(gHostPid, 0) != 0 && errno == ESRCH) quit("the host process is gone");
    }];
    [[NSRunLoop mainRunLoop] addTimer:watch forMode:NSRunLoopCommonModes];
#ifdef OTOMANCER_GUI_TEST_HOOK
    [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer*) { sampleState(); runTestScript(); }];
#endif
    [app run];
  }
  return 0;
}
