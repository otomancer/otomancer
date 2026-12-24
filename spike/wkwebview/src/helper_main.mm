// Process model "helper": the webview lives in this process, in a borderless panel that is kept over the host's view. The plugin writes
// lines to stdin (protocol.h: where the host's view is on the screen); when stdin closes (the plugin is gone, or the host died) this
// process ends by itself.
#import <AppKit/AppKit.h>

#include <signal.h>
#include <unistd.h>

#include <chrono>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <thread>

#include "protocol.h"
#include "spike_view.h"

using wkspike::spikeLog;

// A panel that does not activate this application when clicked (so the host stays the active application) and that can take the keys
// for its text fields.
@interface SpikePanel : NSPanel
@end
@implementation SpikePanel
- (BOOL)canBecomeKeyWindow { return YES; }
- (BOOL)canBecomeMainWindow { return NO; }
@end

namespace {
pid_t g_hostPid = 0;
NSPanel* g_panel = nil;
std::unique_ptr<wkspike::SpikeView> g_view;
int g_hostWindow = 0;
bool g_wanted = false;  // the plugin asked for "show"
bool g_placed = false;  // a frame arrived
std::chrono::steady_clock::time_point g_lastFocus{};

bool inPage() {
  id first = [g_panel firstResponder];
  NSView* v = (__bridge NSView*)g_view->nsView();
  return [first isKindOfClass:[NSView class]] && [(NSView*)first isDescendantOf:v];
}

void quit(const char* why) {
  spikeLog(std::string("helper: ending (") + why + ")");
  if (g_panel) [g_panel orderOut:nil];
  g_view.reset();
  spikeLog("helper: done");
  std::exit(0);
}

void apply(const wkspike::Command& c) {
  switch (c.kind) {
    case wkspike::Command::Frame: {
      [g_panel setFrame:NSMakeRect(c.x, c.y, c.width, c.height) display:YES];
      // The host window's own level, no higher: a raised panel would also cover the host's dialogs ("Save changes?"), which then open
      // behind it. The plugin hides the panel while another window of the host is in front of the host's view.
      if (static_cast<int>([g_panel level]) != c.level) [g_panel setLevel:c.level];
      if (!g_placed) spikeLog("helper: first frame " + std::to_string(c.x) + "," + std::to_string(c.y) + " " + std::to_string(c.width) + "x" +
                              std::to_string(c.height) + " over host window " + std::to_string(c.window) + ", level " + std::to_string(c.level));
      g_placed = true;
      if (g_wanted) {
        // Above the host's window, whatever process it is of (it may be refused: then the panel is only at the host's level).
        g_hostWindow = c.window;
        [g_panel orderWindow:NSWindowAbove relativeTo:c.window];
      }
      break;
    }
    case wkspike::Command::Show:
      g_wanted = true;
      // Shown, not made key: the keys stay with the host until a click on a text field makes the panel key.
      if (g_placed) { [g_panel orderWindow:NSWindowAbove relativeTo:g_hostWindow]; spikeLog("helper: shown (not key)"); }
      break;
    case wkspike::Command::Hide:
      g_wanted = false;
      [g_panel orderOut:nil];
      spikeLog("helper: hidden");
      break;
    case wkspike::Command::Quit: quit("quit command"); break;
  }
}
}  // namespace

int main(int argc, char** argv) {
  signal(SIGPIPE, SIG_IGN);
  int instance = 0;
  for (int i = 1; i + 1 < argc; ++i) {
    if (!std::strcmp(argv[i], "--instance")) instance = std::atoi(argv[i + 1]);
    if (!std::strcmp(argv[i], "--host-pid")) g_hostPid = static_cast<pid_t>(std::atoi(argv[i + 1]));
  }
  @autoreleasepool {
    spikeLog("helper started, host pid " + std::to_string(g_hostPid) + ", instance " + std::to_string(instance));
    NSApplication* app = [NSApplication sharedApplication];
    [app setActivationPolicy:NSApplicationActivationPolicyAccessory];  // no Dock icon, no menu bar

    g_view = std::make_unique<wkspike::SpikeView>("helper process", instance);
    if (!g_view->loadedOK() || !g_view->nsView()) { spikeLog("helper: the webview did not come up"); return 3; }
    g_panel = [[SpikePanel alloc] initWithContentRect:NSMakeRect(100, 100, 640, 480)
                                            styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
    [g_panel setReleasedWhenClosed:NO];
    [g_panel setHidesOnDeactivate:NO];
    [g_panel setOpaque:YES];
    [g_panel setContentView:(__bridge NSView*)g_view->nsView()];

    g_view->where = []() {
      return std::string("in the helper's own panel, over the host's view (not inside it); host pid ") + std::to_string(g_hostPid);
    };
    g_view->onFocus = [](bool wantPage) {
      if (wantPage) {
        if (inPage()) return;
        const auto now = std::chrono::steady_clock::now();
        if (now - g_lastFocus < std::chrono::milliseconds(500)) return;
        g_lastFocus = now;
        const BOOL ok = [g_panel makeFirstResponder:(__bridge NSView*)g_view->nsView()];
        spikeLog(std::string("focus to the page (a text field): ") + (ok ? "ok" : "refused") + ", panel is key: " + ([g_panel isKeyWindow] ? "yes" : "no"));
      } else if (g_view->policy() == "release") {
        // Give up the key: taking the panel off the screen and putting it back (not key) leaves the keys to whatever else the system picks.
        if ([g_panel isKeyWindow]) {
          [g_panel orderOut:nil];
          [g_panel orderWindow:NSWindowAbove relativeTo:g_hostWindow];
          spikeLog(std::string("focus released: the panel gave up the key, key now: ") + ([g_panel isKeyWindow] ? "still the panel" : "not the panel"));
        }
        // Another process's window cannot be made first responder from here: the best is to make the host the active application again.
        NSRunningApplication* host = [NSRunningApplication runningApplicationWithProcessIdentifier:g_hostPid];
        const BOOL ok = host ? [host activateWithOptions:NSApplicationActivateIgnoringOtherApps] : NO;
        spikeLog(std::string("focus released: asked the host application to become active: ") + (ok ? "ok" : "refused or not found") +
                 ", host active: " + (host && [host isActive] ? "yes" : "no"));
      }
    };
    g_view->onSpace = [](bool) { spikeLog("forward: not possible from a helper process (no way into another process's responder chain)"); };

    // stdin: one command per line, on a thread of its own; applied on the main thread.
    // If the main thread does not act on "quit" or the closed pipe within two seconds (it is blocked: a Keychain dialog, say), this
    // process ends anyway: a helper must never outlive its plugin.
    static auto watchdog = [] {
      std::thread([] {
        std::this_thread::sleep_for(std::chrono::seconds(2));
        spikeLog("helper: the main thread did not end the process in 2 s: ending by force");
        _exit(4);
      }).detach();
    };
    std::thread([] {
      std::string pending;
      char buf[256];
      ssize_t n;
      while ((n = read(0, buf, sizeof buf)) > 0) {
        pending.append(buf, static_cast<size_t>(n));
        for (size_t nl; (nl = pending.find('\n')) != std::string::npos;) {
          const std::string line = pending.substr(0, nl + 1);
          pending.erase(0, nl + 1);
          if (const auto c = wkspike::parseCommand(line)) {
            if (c->kind == wkspike::Command::Quit) watchdog();
            dispatch_async(dispatch_get_main_queue(), ^{ apply(*c); });
          } else {
            spikeLog("helper: refused a line: " + wkspike::cleanLogText(line));
          }
        }
      }
      watchdog();
      dispatch_async(dispatch_get_main_queue(), ^{ quit("stdin closed"); });
    }).detach();

    // App Nap and WebKit's own throttling stop a background application whose windows are covered: ask not to be napped, and say in
    // the log, every two seconds while the page is open, what the system thinks of the panel (that is the evidence for the ADR).
    static id activity = [[NSProcessInfo processInfo] beginActivityWithOptions:NSActivityUserInitiatedAllowingIdleSystemSleep
                                                                        reason:@"wkspike webview"];
    (void)activity;
    [NSTimer scheduledTimerWithTimeInterval:2.0 repeats:YES block:^(NSTimer*) {
      if (!g_wanted) return;
      const NSRect f = [g_panel frame];
      spikeLog(std::string("helper: panel visible=") + ([g_panel isVisible] ? "1" : "0") + " occlusionVisible=" +
               (([g_panel occlusionState] & NSWindowOcclusionStateVisible) ? "1" : "0") + " key=" + ([g_panel isKeyWindow] ? "1" : "0") +
               " level=" + std::to_string(static_cast<int>([g_panel level])) + " onActiveSpace=" + ([g_panel isOnActiveSpace] ? "1" : "0") +
               " frame=" + std::to_string(static_cast<int>(f.origin.x)) + "," + std::to_string(static_cast<int>(f.origin.y)) + " " +
               std::to_string(static_cast<int>(f.size.width)) + "x" + std::to_string(static_cast<int>(f.size.height)));
    }];

    // The host died without closing the pipe cleanly: this process goes with it.
    [NSTimer scheduledTimerWithTimeInterval:1.0 repeats:YES block:^(NSTimer*) {
      if (g_hostPid > 0 && kill(g_hostPid, 0) != 0) quit("the host is gone");
    }];
    [app run];
  }
  return 0;
}
