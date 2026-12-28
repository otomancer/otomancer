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
//
// A Reference image (docs/plugin-window.md, Images on macOS): the page's file picker (`<input type="file">`) is answered here, with an open
// panel of our own (`chooseFile`): choc's own handler opens it as a sheet of the non-activating panel, which is not key and is taken off the
// screen with it. Ours is a window of its own, above the host's, not modal (so the heartbeat and every command keep being served), and the
// helper activates itself for it (the Plugin host yields to it, `dialog 1`) and gives the activation back to the host when it is done.
// The Edit menu (`installEditMenu`) is what makes Cmd+V, Cmd+C and Cmd+A reach the page: a program with no menu has no key equivalents.
#import <AppKit/AppKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <WebKit/WebKit.h>
#include <objc/runtime.h>

#include <dlfcn.h>
#include <signal.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <thread>
#include <vector>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "panel_protocol.h"
#include "ui_assets.h"
#include "ui_log.h"

using otomancer::uiLogText;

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
  uiLogText("helper", std::string("ending (") + why + ")");
  if (gPanel) [gPanel orderOut:nil];
  gView.reset();
  std::exit(0);
}

// A window on the screen, as the system lists it: its number, owner process, layer and bounds (the screen's own coordinates, the origin at the
// top left of the main display), no title or name.
using otomancer::panel::ScreenWindow;

#ifdef OTOMANCER_GUI_TEST_HOOK
// Test hooks: the host's window is left out of the screen's list until this time (a Space transition: the host is not on the active Space yet),
// and the panel is taken to be stranded (visible for AppKit, not on the screen's list) until this recovery stage has been done.
std::chrono::steady_clock::time_point gHostHiddenUntil;
int gPretendStrand = 0;
#endif

// The screen's windows, front to back.
std::vector<ScreenWindow> screenWindows() {
  std::vector<ScreenWindow> windows;
  CFArrayRef info = CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID);
  if (!info) return windows;
  for (CFIndex i = 0; i < CFArrayGetCount(info); ++i) {
    auto entry = static_cast<CFDictionaryRef>(CFArrayGetValueAtIndex(info, i));
    ScreenWindow w;
    auto number = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowNumber));
    if (!number || !CFNumberGetValue(number, kCFNumberIntType, &w.number)) continue;
    if (auto pid = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowOwnerPID))) CFNumberGetValue(pid, kCFNumberIntType, &w.pid);
    if (auto layer = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowLayer))) CFNumberGetValue(layer, kCFNumberIntType, &w.layer);
    if (auto alpha = static_cast<CFNumberRef>(CFDictionaryGetValue(entry, kCGWindowAlpha))) CFNumberGetValue(alpha, kCFNumberDoubleType, &w.alpha);
    CGRect r = CGRectZero;
    if (auto bounds = static_cast<CFDictionaryRef>(CFDictionaryGetValue(entry, kCGWindowBounds))) CGRectMakeWithDictionaryRepresentation(bounds, &r);
    w.bounds = {r.origin.x, r.origin.y, r.size.width, r.size.height};
#ifdef OTOMANCER_GUI_TEST_HOOK
    if (w.number == gHostWindow && std::chrono::steady_clock::now() < gHostHiddenUntil) continue;
    if (gPretendStrand > 0 && w.number == static_cast<int>([gPanel windowNumber])) continue;
#endif
    windows.push_back(w);
  }
  CFRelease(info);
  return windows;
}

// The screen's windows, front to back (their numbers).
std::vector<int> screenOrder() {
  std::vector<int> order;
  for (const ScreenWindow& w : screenWindows()) order.push_back(w.number);
  return order;
}

// Directly above the host's window, in the host's level: a dialog of the host stays above the panel, and another program's window that is in
// front of the host's window is in front of the panel.
// Not before the host's window is in the screen's list: when it is not yet on the active Space (another program's full-screen Space is going
// away), a panel ordered then is left on the other Space, "visible" for AppKit and never seen. The 0.2 s timer orders it when the host is there.
void orderAboveHost(const std::vector<int>* known = nullptr) {  // `known`: the screen's list the caller has just read (one query a tick)
  if (!gPlaced || !gWanted || gHostWindow == 0) return;
  if (!otomancer::panel::hostIsOnScreen(known ? *known : screenOrder(), gHostWindow)) return;
  [gPanel orderWindow:NSWindowAbove relativeTo:gHostWindow];
}

// The panel: borderless, non-activating, not hidden when the program is not active.
NSPanel* makePanel(NSRect frame) {
  NSPanel* panel = [[OtomancerPanel alloc] initWithContentRect:frame
                                                     styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
                                                       backing:NSBackingStoreBuffered
                                                         defer:NO];
  [panel setReleasedWhenClosed:NO];
  [panel setHidesOnDeactivate:NO];
  [panel setOpaque:YES];
  [panel setHasShadow:NO];
  [panel setCollectionBehavior:NSWindowCollectionBehaviorFullScreenAuxiliary];
  return panel;
}

// ---- A panel that is on the screen and stays occluded (docs/plugin-window.md, macOS, Switching to another program and back) ---------------------------
// The panel's rectangle in the screen's coordinates (the origin at the top left of the main display), as the window list gives bounds.
otomancer::panel::Rect panelBoundsOnScreen() {
  const NSRect f = [gPanel frame];
  const double mainHeight = [[NSScreen screens] count] ? [[NSScreen screens][0] frame].size.height : 0;
  return {f.origin.x, mainHeight - (f.origin.y + f.size.height), f.size.width, f.size.height};
}

// The windows around the host's and the panel's, front to back, as "number/pid/layer": the front of the list down to the lower of the two (at most
// fourteen). Numbers, owner process ids and layers only: no title, no name, nothing of what the windows show.
std::string orderAround() {
  const auto windows = screenWindows();
  const int panelNumber = static_cast<int>([gPanel windowNumber]);
  size_t last = 0;
  bool hostOn = false, panelOn = false;
  for (size_t i = 0; i < windows.size(); ++i) {
    if (windows[i].number == gHostWindow) { hostOn = true; last = std::max(last, i); }
    if (windows[i].number == panelNumber) { panelOn = true; last = std::max(last, i); }
  }
  std::string text = std::string("host window ") + std::to_string(gHostWindow) + (hostOn ? " on the screen" : " NOT on the screen") + ", panel " +
                     std::to_string(panelNumber) + (panelOn ? " on the screen" : " NOT on the screen") + " level " + std::to_string(static_cast<int>([gPanel level])) +
                     "; front to back (window/pid/layer, H host, P panel):";
  const size_t shown = std::min<size_t>(windows.size(), (hostOn || panelOn) ? std::min<size_t>(last + 2, 14) : 8);
  for (size_t i = 0; i < shown; ++i)
    text += " " + std::to_string(windows[i].number) + "/" + std::to_string(windows[i].pid) + "/" + std::to_string(windows[i].layer) +
            (windows[i].number == gHostWindow ? "H" : windows[i].number == panelNumber ? "P" : "");
  if (shown < windows.size()) text += " ... (" + std::to_string(windows.size()) + " in all)";
  return text;
}

// Two budgets, so that the ordinary comings and goings (another program in front of the host, a show) can never use up the lines that say why a
// panel is stuck: sixty lines of window order for the ordinary, sixty apart for the stuck panel (stages, the guards, giving up, the restart).
int gOrderLogs = 0, gStuckLogs = 0;
void logOrder(const std::string& what, bool stuck = false) {
  int& used = stuck ? gStuckLogs : gOrderLogs;
  if (used >= 60) {
    if (used++ == 60) uiLogText("helper", stuck ? "stuck-panel lines are not logged any more in this session (sixty)" : "window order is not logged any more in this session (sixty lines; the stuck panel has its own)");
    return;
  }
  ++used;
  uiLogText("helper", what + ": " + orderAround());
}
void logStuck(const std::string& what) { logOrder(what, true); }

#ifdef OTOMANCER_GUI_TEST_HOOK
int gPretendStuck = 0;  // test hook: the panel is taken to be occluded, with nothing over it, until this stage has been done (9: never)
#endif

bool panelOccluded() {
  if (![gPanel isVisible]) return false;
#ifdef OTOMANCER_GUI_TEST_HOOK
  if (gPretendStuck > 0) return true;
#endif
  return !([gPanel occlusionState] & NSWindowOcclusionStateVisible);
}

std::chrono::steady_clock::time_point gOccludedSince, gLastRecovery, gVisibleSince, gProblemSince;
bool gOccludedNow = false, gProblemNow = false;
int gRecoveryAttempts = 0;  // stages done in this stretch (1 reorder, 2 fresh panel, 3 asks the Plugin to restart the helper)
int gRecoveryTotal = 0;     // all of them in this helper's life (the test hook shows it)
bool gGaveUp = false;       // the stages are done and the panel is still occluded: nothing more until the next hide or show
bool gCoveredLogged = false, gBlockedLogged = false;
bool gVisibleStamped = false;
int gPanelsMade = 1;

// The occlusion state of the panel changed (the system says so): the log keeps each change, with the order of the windows around it.
void occlusionChanged() {
  const bool occluded = panelOccluded();
  if (occluded == gOccludedNow) return;
  gOccludedNow = occluded;
  if (occluded) gOccludedSince = std::chrono::steady_clock::now();
  logOrder(std::string("panel occlusion: ") + (occluded ? "occluded" : "visible") + " (wanted=" + (gWanted ? "1" : "0") + " key=" + ([gPanel isKeyWindow] ? "1" : "0") + ")");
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
    uiLogText("helper", std::string(when) + " after the show: page " + (result.isString() ? std::string(result.getString()) : std::string("?")) +
                        ", panel visible=" + ([gPanel isVisible] ? "1" : "0") + " occluded=" + (([gPanel occlusionState] & NSWindowOcclusionStateVisible) ? "0" : "1") +
                        " key=" + ([gPanel isKeyWindow] ? "1" : "0") + ", webview " + std::to_string(static_cast<int>(view.size.width)) + "x" +
                        std::to_string(static_cast<int>(view.size.height)) + " in panel content " + std::to_string(static_cast<int>(content.size.width)) + "x" +
                        std::to_string(static_cast<int>(content.size.height)) + (page && [page window] == gPanel ? ", webview is in the panel" : ", webview is NOT in the panel") + "; " + orderAround());
  });
}

// ---- The file picker -------------------------------------------------------------------------------------------------------------------------

NSOpenPanel* gOpenPanel = nil;       // the dialog that is open, if one is
void (^gOpenDone)(NSArray<NSURL*>*) = nil;  // the page's completion handler for it, until it is called (once)
std::chrono::steady_clock::time_point gOpenedAt;
pid_t gPreviousPid = 0;              // the application that was frontmost when it opened (the Plugin host, or another: Bitwig keeps plug-ins in a process that is not)
bool gHostWasActive = false;         // ... and it was the Plugin host
int gDialogsOpened = 0;
std::string gLastDialog = "none";    // what became of the last one, for the log and the test hook
#ifdef OTOMANCER_GUI_TEST_HOOK
NSURL* gGiveURL = nil;               // test hook: the file to hand to the page in place of what the dialog chose (the dialog is cancelled)
bool gPretendLost = false;           // test hook: the open dialog is taken to be gone from the screen (orderOut does not take a remote panel off it)
#endif

void activateHelper() {
  if (@available(macOS 14.0, *)) [NSApp activate];
  else [NSApp activateIgnoringOtherApps:YES];
}

pid_t frontmostPid() {
  if ([NSApp isActive]) return getpid();
  NSRunningApplication* front = [[NSWorkspace sharedWorkspace] frontmostApplication];
  return front ? [front processIdentifier] : 0;
}

// The activation goes back to the application that had it when the dialog opened (the Plugin host, if that cannot be found), but only if this
// program still has it: a user who switched to another program meanwhile is not pulled back.
void giveActivationBack() {
  const pid_t target = otomancer::panel::activationHandback(frontmostPid(), getpid(), gPreviousPid, gHostPid);
  if (target <= 0) {
    uiLogText("helper", "the dialog is closed and the activation stays where the user put it");
    return;
  }
  NSRunningApplication* app = [NSRunningApplication runningApplicationWithProcessIdentifier:target];
  if (!app && gHostPid > 0) app = [NSRunningApplication runningApplicationWithProcessIdentifier:gHostPid];  // the one it came from is gone
  if (!app) return;
  uiLogText("helper", "the activation goes back to pid " + std::to_string([app processIdentifier]));
  if (@available(macOS 14.0, *)) {
    [NSApp yieldActivationToApplication:app];
    [app activateWithOptions:0];
  } else {
    [app activateWithOptions:NSApplicationActivateIgnoringOtherApps];
  }
}

// The dialog is over, however: the page is answered once, the Plugin told, the activation given back. An answer from a panel that was given up on
// (`panel` is not the open one) is ignored.
void finishDialog(NSOpenPanel* panel, NSArray<NSURL*>* urls, const std::string& how) {
  if (panel != gOpenPanel) return;
  gOpenPanel = nil;
#ifdef OTOMANCER_GUI_TEST_HOOK
  gPretendLost = false;
#endif
  auto done = gOpenDone;
  gOpenDone = nil;
  gLastDialog = how;
  uiLogText("helper", "the file dialog is closed: " + how);
  if (done) done(urls.count ? urls : nil);
  writeLine("dialog 0\n");
  giveActivationBack();
}

// Whether the open dialog is no longer on the screen: the window says it is not visible, or the system's list of the screen's windows has no such window.
bool dialogIsGone() {
  if (!gOpenPanel) return false;
#ifdef OTOMANCER_GUI_TEST_HOOK
  if (gPretendLost) return true;
#endif
  if (![gOpenPanel isVisible]) return true;
  const int number = static_cast<int>([gOpenPanel windowNumber]);
  for (int n : screenOrder())
    if (n == number) return false;
  return true;
}

// An open panel for the page's `<input type="file">` (the only one the app has: an image). Called on the main thread, and `done` is called once:
// with the chosen files, or nil. A second request while one is open is refused at once; a panel that is not on the screen and never answered
// (the system lost it) is given up on, and the page answered with nil, so that the attach button is never dead for the session.
void chooseFile(void (^done)(NSArray<NSURL*>*)) {
  if (gOpenPanel) {
    if (std::chrono::steady_clock::now() - gOpenedAt > std::chrono::seconds(2) && dialogIsGone()) {
      uiLogText("helper", "the file dialog that was open is not on the screen and never answered: it is given up on");
      finishDialog(gOpenPanel, nil, "gone without an answer (not on the screen)");
    } else {
      uiLogText("helper", "a file dialog is already open: the second request is refused");
      done(nil);
      return;
    }
  }
  NSOpenPanel* panel = [NSOpenPanel openPanel];
  [panel setAllowsMultipleSelection:NO];
  [panel setCanChooseFiles:YES];
  [panel setCanChooseDirectories:NO];
  [panel setAllowedContentTypes:@[UTTypeImage]];  // HEIC, PNG, JPEG, WebP, GIF... (the page says what it cannot read)
  [panel setHidesOnDeactivate:NO];
  // Above the host's window, whatever level it has, as a dialog is.
  [panel setLevel:std::max(static_cast<NSInteger>([gPanel level]), static_cast<NSInteger>(NSModalPanelWindowLevel))];
  const pid_t front = frontmostPid();
  gPreviousPid = front == getpid() ? 0 : front;
  gHostWasActive = gPreviousPid > 0 && gPreviousPid == gHostPid;
  gOpenPanel = panel;
  gOpenDone = done;
  gOpenedAt = std::chrono::steady_clock::now();
  ++gDialogsOpened;
  uiLogText("helper", "a file dialog is opened (frontmost application: pid " + std::to_string(gPreviousPid) + (gHostWasActive ? ", the host" : ", not the host") + ")");
  writeLine("dialog 1\n");  // the Plugin host yields the activation to this program (macOS 14 and later ask for it)
  activateHelper();
  [panel beginWithCompletionHandler:^(NSModalResponse response) {
    NSArray<NSURL*>* urls = response == NSModalResponseOK ? [panel URLs] : nil;
    std::string how = urls.count ? "a file was chosen" : "cancelled";
#ifdef OTOMANCER_GUI_TEST_HOOK
    if (gGiveURL) {
      urls = @[gGiveURL];
      gGiveURL = nil;
      how = "a file was given to the page by the test, not chosen in the dialog";
    }
#endif
    finishDialog(panel, urls, how);
  }];
  // Activation can be refused the first time (macOS 14 and later give it only to a program the active one yielded to): asked again a few times,
  // as long as the user has not gone to some other program.
  for (int i = 1; i <= 8; ++i)
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, i * 250 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
      if (gOpenPanel != panel || [NSApp isActive]) return;
      if (!otomancer::panel::shouldRetryActivation(frontmostPid(), getpid(), gPreviousPid)) return;
      activateHelper();
      [panel makeKeyAndOrderFront:nil];
    });
}

// Replaces what choc does for the page's file input (a sheet of the webview's window) with `chooseFile`.
void installFilePicker() {
  id delegate = [static_cast<WKWebView*>(pageView()) UIDelegate];
  if (!delegate) {
    uiLogText("helper", "the webview has no UI delegate: its own file dialog stays");
    return;
  }
  const SEL select = @selector(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:);
  IMP imp = imp_implementationWithBlock(^(id, WKWebView*, WKOpenPanelParameters*, WKFrameInfo*, void (^handler)(NSArray<NSURL*>*)) { chooseFile(handler); });
  class_replaceMethod(object_getClass(delegate), select, imp, "v@:@@@@?");
}

// The Edit menu, which no one sees (the program has no menu bar): Cmd+X, C, V, A and Z are key equivalents of menu items, and a program with
// no menu gets none of them, so a paste in the page (an image, an API key) would do nothing. The items have no target: the first responder, the
// webview, answers.
void installEditMenu() {
  NSMenu* bar = [[NSMenu alloc] init];
  NSMenuItem* top = [[NSMenuItem alloc] init];
  [bar addItem:top];
  NSMenu* edit = [[NSMenu alloc] initWithTitle:@"Edit"];
  auto add = [&](NSString* title, SEL action, NSString* key, NSEventModifierFlags extra) {
    NSMenuItem* item = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:key];
    [item setKeyEquivalentModifierMask:NSEventModifierFlagCommand | extra];
    [edit addItem:item];
  };
  add(@"Undo", @selector(undo:), @"z", 0);
  add(@"Redo", @selector(redo:), @"z", NSEventModifierFlagShift);
  [edit addItem:[NSMenuItem separatorItem]];
  add(@"Cut", @selector(cut:), @"x", 0);
  add(@"Copy", @selector(copy:), @"c", 0);
  add(@"Paste", @selector(paste:), @"v", 0);
  add(@"Select All", @selector(selectAll:), @"a", 0);
  [top setSubmenu:edit];
  [NSApp setMainMenu:bar];
}

// ---- The recovery of a panel that stays occluded (docs/plugin-window.md, macOS, Switching to another program and back) ------------------------

void resetRecovery() {  // a hide or a show: the next stretch starts afresh
  gRecoveryAttempts = 0;
  gGaveUp = false;
  gCoveredLogged = gBlockedLogged = false;
  gVisibleStamped = false;
}

// Stage 2: a fresh panel, the same webview moved into it (the one thing known to cure a grey window is closing and reopening it: a new window
// the page is in, so that WebKit reads again whether it is visible). The old panel is taken off the screen. Never run while the panel has the keys.
void replacePanel() {
  NSPanel* old = gPanel;
  NSPanel* fresh = makePanel([old frame]);
  [fresh setLevel:[old level]];
  NSView* page = pageView();
  [old setContentView:[[NSView alloc] initWithFrame:[[old contentView] frame]]];  // lets go of the webview
  [fresh setContentView:page];
  gPanel = fresh;
  ++gPanelsMade;
  [old orderOut:nil];
  orderAboveHost();
}

// Whether the panel is on the active Space (the test hook can pretend it is not, with the panel still in the screen's list).
#ifdef OTOMANCER_GUI_TEST_HOOK
int gPretendOffSpace = 0;
#endif
bool panelOnActiveSpace() {
#ifdef OTOMANCER_GUI_TEST_HOOK
  if (gPretendOffSpace > 0) return false;
#endif
  return [gPanel isOnActiveSpace];
}

// The screen is locked, or the screen saver is on (a window at its level): the user is not there, and the helper is not restarted for what the
// lock screen does to the windows.
bool screenLockedOrSaver(const std::vector<ScreenWindow>& windows) {
  for (const ScreenWindow& w : windows)
    if (w.layer >= 1000) return true;
  bool locked = false;
  if (CFDictionaryRef session = CGSessionCopyCurrentDictionary()) {
    if (auto value = static_cast<CFBooleanRef>(CFDictionaryGetValue(session, CFSTR("CGSSessionScreenIsLocked")))) locked = CFBooleanGetValue(value);
    CFRelease(session);
  }
  return locked;
}

// The host's window has not been in the screen's list for a while: said once, and the panel is ordered above it as it was before the rule above.
std::chrono::steady_clock::time_point gHostAbsentSince;
bool gHostAbsentStamped = false, gHostAbsentLogged = false;

// Every tick: the panel above the host's window (when it is not, or not on the screen), from the one list read for the tick.
void keepPanelAboveHost(const std::vector<int>& order) {
  if (otomancer::panel::hostIsOnScreen(order, gHostWindow)) {
    gHostAbsentStamped = gHostAbsentLogged = false;
    if (![gPanel isVisible] || otomancer::panel::panelNeedsReorder(order, gHostWindow, static_cast<int>([gPanel windowNumber]))) orderAboveHost(&order);
    return;
  }
  const auto now = std::chrono::steady_clock::now();
  if (!gHostAbsentStamped) { gHostAbsentStamped = true; gHostAbsentSince = now; }
  const long ms = static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(now - gHostAbsentSince).count());
  if (!otomancer::panel::hostAbsentTooLong(ms) || [gPanel isVisible]) return;
  if (!gHostAbsentLogged) {
    gHostAbsentLogged = true;
    logOrder("host window " + std::to_string(gHostWindow) + " has not been in the screen's list for " + std::to_string(ms) + " ms while the panel is wanted: the panel is ordered above it all the same");
  }
  [gPanel orderWindow:NSWindowAbove relativeTo:gHostWindow];
}

// A moment after the active Space changed: a panel that AppKit calls visible and that is not on the screen's list (or not on the active Space)
// while the host's window is, was left on the other Space. Taken off the screen and ordered again, which is not one of the stages.
void afterSpaceChange() {
  if (!gWanted || !gPlaced || ![gPanel isVisible]) return;
  const auto order = screenOrder();
  if (!otomancer::panel::panelIsStranded(order, gHostWindow, static_cast<int>([gPanel windowNumber]), panelOnActiveSpace())) return;
  if (screenLockedOrSaver(screenWindows())) return;
  if ([gPanel isKeyWindow] || gKeysWanted || gOpenPanel) return;  // the stages' guards apply: the timer finds it again
  logOrder("after the Space change the panel is not on the screen: ordered again");
  [gPanel orderOut:nil];
  orderAboveHost();
}

// Run by the timer: a panel that should be shown, is "visible" for AppKit and is in trouble: occluded for a while, or stranded (not on the screen's
// list, or not on the active Space, while the host's window is on the screen: a panel left behind on another Space). If windows in front of an
// occluded panel cover it, that is the user's doing (another program is in front of the host) and nothing is done: the host's own windows and the
// system's (layer 20 and above) do not count as a cover, and a panel that is not on the screen is not covered by anything. Otherwise it is
// stuck, and is helped by stages, a second apart: 1, taken off the screen and ordered directly above the host's window; 2, a fresh panel with the
// same webview; 3, the Plugin is asked to start the helper again (a fresh page, as closing and reopening the window makes). Then it gives up
// until the next hide or show, and the count comes back to nought only when the panel stayed visible for five seconds, so a panel that flips
// cannot be helped for ever. Never while the panel has the keys or a text field wants them, a file dialog is open or the display is asleep.
// No stage orders the panel to the front of anything.
void recoverIfStuck(const std::vector<ScreenWindow>& windows, const std::vector<int>& order) {
  if (!gWanted || !gPlaced || gHostWindow == 0 || ![gPanel isVisible]) { gOccludedNow = false; gProblemNow = false; gVisibleStamped = false; return; }
  occlusionChanged();
  if (!otomancer::panel::hostIsOnScreen(order, gHostWindow)) { gProblemNow = false; return; }  // the host's window is not on the screen: nothing to be above
  const int panelNumber = static_cast<int>([gPanel windowNumber]);
  bool pretendStuck = false;
#ifdef OTOMANCER_GUI_TEST_HOOK
  pretendStuck = gPretendStuck > 0;
#endif
  const bool stranded = otomancer::panel::panelIsStranded(order, gHostWindow, panelNumber, panelOnActiveSpace());
  const bool listedOffSpace = stranded && std::find(order.begin(), order.end(), panelNumber) != order.end();
  const auto now = std::chrono::steady_clock::now();
  const auto ms = [&](std::chrono::steady_clock::time_point t) { return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(now - t).count()); };
  if (!gOccludedNow && !stranded) {
    gProblemNow = false;
    if (!gVisibleStamped) { gVisibleStamped = true; gVisibleSince = now; }
    if (otomancer::panel::recoveryCountResets(ms(gVisibleSince))) { gRecoveryAttempts = 0; gCoveredLogged = gBlockedLogged = false; }
    return;
  }
  gVisibleStamped = false;
  if (!gProblemNow) { gProblemNow = true; gProblemSince = now; }
  if (gGaveUp) return;
  if (!otomancer::panel::shouldTryRecovery(ms(gProblemSince), gRecoveryAttempts == 0 ? 1000000L : ms(gLastRecovery), gRecoveryAttempts)) return;
  if (gRecoveryAttempts >= otomancer::panel::recoveryStagesAllowed(listedOffSpace)) {  // a host window on all Spaces: the reorder is all there is
    gGaveUp = true;
    logStuck("panel is in the screen's list but not on the active Space: it was reordered, and a fresh panel or a restart would not help: nothing more until the next hide or show");
    return;
  }
  if (!stranded && !pretendStuck &&
      otomancer::panel::isCoveredBy(panelBoundsOnScreen(), otomancer::panel::coveringRects(windows, panelNumber, static_cast<int>(getpid()), static_cast<int>(gHostPid)))) {
    if (!gCoveredLogged) { gCoveredLogged = true; logOrder("panel occluded and covered by windows in front of it: left alone"); }
    return;
  }
  const std::string blocked = otomancer::panel::recoveryBlockedBy([gPanel isKeyWindow], gKeysWanted, gOpenPanel != nil, CGDisplayIsAsleep(CGMainDisplayID()), screenLockedOrSaver(windows));
  if (!blocked.empty()) {
    if (!gBlockedLogged) { gBlockedLogged = true; logStuck("panel in trouble with nothing over it: recovery postponed, " + blocked); }
    return;
  }
  gBlockedLogged = false;
  gLastRecovery = now;
  const int step = ++gRecoveryAttempts;
  ++gRecoveryTotal;
  logStuck(std::string(stranded ? "panel not on the screen's list or not on the active Space while the host's window is, for " : "panel occluded for ") + std::to_string(ms(gProblemSince)) +
           " ms with nothing over it: recovery " + std::to_string(step));
  if (step == 1) {
    [gPanel orderOut:nil];
    orderAboveHost();
  } else if (step == 2) {
    replacePanel();
  } else {
    writeLine("restart-me\n");  // the Plugin starts the helper again, once per show, and only if no text field has the keys
    gGaveUp = true;
    logStuck("recovery done: the Plugin is asked to restart the helper, and nothing more is tried until the next hide or show");
  }
#ifdef OTOMANCER_GUI_TEST_HOOK
  if (gPretendStuck > 0 && gPretendStuck < 9 && step >= gPretendStuck) gPretendStuck = 0;  // this stage "cured" it
  if (gPretendStrand > 0 && gPretendStrand < 9 && step >= gPretendStrand) gPretendStrand = 0;
#endif
}

// ---- Following the host's window while it is moved (docs/plugin-window.md, macOS, Following the host's window) ----
// The Plugin's frame comes on its own tick and through the pipe, so a moving host window is seen late. While the host's window moves, this
// process reads the window's bounds itself, at the display's rate, and keeps the panel at the window's position plus the offset the Plugin's
// frame gave. The Plugin's frame stays the authority when the window stands still and for a size (`MoveFollower`, panel_protocol.h).
// When it stands still nothing runs here but what ran before: the 0.2 s timer's one reading of the screen's list is looked at for the host's
// bounds, and a frame line (one when the view changes, one a second) costs one reading of the one window.
otomancer::panel::MoveFollower gFollower;
NSTimer* gFollowTimer = nil;
#ifdef OTOMANCER_GUI_TEST_HOOK
bool gSampleQuiet = false;  // test hook: no sampling (the capture of the panel's pixels takes the main thread for a while: a lag measurement is not made with it)
bool gFollowOn = std::getenv("OTOMANCER_GUI_TEST_NO_FOLLOW") == nullptr;  // test hook: off, the panel is moved by the Plugin's frames alone (the "before" of the measurement)
#else
constexpr bool gFollowOn = true;
#endif

long nowMs() { return static_cast<long>(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count()); }

double mainDisplayHeight() { return [[NSScreen screens] count] ? [[NSScreen screens][0] frame].size.height : 0; }

otomancer::panel::Rect toRect(CGRect r) { return {r.origin.x, r.origin.y, r.size.width, r.size.height}; }

// The bounds of the host's window alone, in Cocoa's coordinates. CGWindowListCreateDescriptionFromArray takes the window numbers themselves as the
// elements of the array (not CFNumbers) and answers one dictionary a window; the bounds need no Screen Recording permission (the title would).
std::optional<otomancer::panel::Rect> hostBoundsNow() {
  if (gHostWindow == 0) return std::nullopt;
  const void* ids[1] = {reinterpret_cast<const void*>(static_cast<uintptr_t>(gHostWindow))};
  CFArrayRef wanted = CFArrayCreate(kCFAllocatorDefault, ids, 1, nullptr);
  if (!wanted) return std::nullopt;
  CFArrayRef info = CGWindowListCreateDescriptionFromArray(wanted);
  CFRelease(wanted);
  if (!info) return std::nullopt;
  std::optional<otomancer::panel::Rect> bounds;
  if (CFArrayGetCount(info) > 0) {
    auto entry = static_cast<CFDictionaryRef>(CFArrayGetValueAtIndex(info, 0));
    CGRect r = CGRectZero;
    if (auto b = static_cast<CFDictionaryRef>(CFDictionaryGetValue(entry, kCGWindowBounds)); b && CGRectMakeWithDictionaryRepresentation(b, &r) && r.size.width > 0)
      bounds = otomancer::panel::flipToCocoa(toRect(r), mainDisplayHeight());
  }
  CFRelease(info);
  return bounds;
}

void putPanel(const otomancer::panel::Rect& r) {
  const NSRect now = [gPanel frame];
  if (now.size.width == r.width && now.size.height == r.height) {
    if (now.origin.x != r.x || now.origin.y != r.y) [gPanel setFrameOrigin:NSMakePoint(r.x, r.y)];
  } else {
    [gPanel setFrame:NSMakeRect(r.x, r.y, r.width, r.height) display:YES];
  }
}

void stopFollowing() {
  [gFollowTimer invalidate];
  gFollowTimer = nil;
}

void followTick() {
  if (!gPlaced || !gWanted || ![gPanel isVisible]) { gFollower.reset(); stopFollowing(); return; }
  const auto host = hostBoundsNow();
  if (!host) { gFollower.reset(); stopFollowing(); return; }  // the host's window is gone (closed, or replaced without a hide): nothing to follow
  if (const auto target = gFollower.onHostBounds(*host, nowMs())) putPanel(*target);
  if (!gFollower.active()) stopFollowing();
}

// The timer that runs only while the window moves: at the display's rate (at least 60 a second), in every run loop mode.
void startFollowing() {
  if (gFollowTimer || !gFollower.active()) return;
  double hz = 60;
  if (@available(macOS 12.0, *)) hz = std::max<double>(60, static_cast<double>([[NSScreen mainScreen] maximumFramesPerSecond]));
  gFollowTimer = [NSTimer timerWithTimeInterval:1.0 / hz repeats:YES block:^(NSTimer*) { followTick(); }];
  [[NSRunLoop mainRunLoop] addTimer:gFollowTimer forMode:NSRunLoopCommonModes];
}

// The 0.2 s timer has the screen's list already: a move that the Plugin's frames have not told yet is seen there.
void followFromList(const std::vector<ScreenWindow>& windows) {
  if (!gFollowOn) return;
  for (const ScreenWindow& w : windows) {
    if (w.number != gHostWindow) continue;
    const auto bounds = otomancer::panel::flipToCocoa(w.bounds, mainDisplayHeight());
    if (const auto target = gFollower.onHostBounds(bounds, nowMs())) putPanel(*target);
    startFollowing();
    return;
  }
}

void apply(const std::string& line) {
  if (!line.empty() && line.front() == '{') {
    if (gView)
      gView->evaluateJavascript("window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");");
    return;
  }
  if (const auto frame = otomancer::panel::parseFrame(line)) {
    if (frame->window != gHostWindow) gFollower.reset();
    gHostWindow = frame->window;
    otomancer::panel::Rect rect{static_cast<double>(frame->x), static_cast<double>(frame->y), static_cast<double>(frame->width), static_cast<double>(frame->height)};
    const auto host = gFollowOn ? hostBoundsNow() : std::optional<otomancer::panel::Rect>();
    if (host) {
      const auto target = gFollower.onFrame(rect, *host, nowMs());  // during a move the frame is old: the host's position is used
      startFollowing();
      if (target) {  // the frame path moves the panel as it always did
        const NSRect plain = NSMakeRect(target->x, target->y, target->width, target->height);
        if (!NSEqualRects(plain, [gPanel frame])) [gPanel setFrame:plain display:YES];
      }
    } else {
      gFollower.reset();  // as it was before: the frame is the panel's frame
      const NSRect plain = NSMakeRect(frame->x, frame->y, frame->width, frame->height);
      if (!NSEqualRects(plain, [gPanel frame])) [gPanel setFrame:plain display:YES];
    }
    if (static_cast<int>([gPanel level]) != frame->level) [gPanel setLevel:frame->level];
    if (!gPlaced) uiLogText("helper", "first frame " + std::to_string(frame->x) + "," + std::to_string(frame->y) + " " + std::to_string(frame->width) + "x" +
                                      std::to_string(frame->height) + " over host window " + std::to_string(frame->window) + ", level " + std::to_string(frame->level));
    gPlaced = true;
    orderAboveHost();
  } else if (line == "show") {
    const bool first = !gWanted;
    gWanted = true;
    if (first) resetRecovery();
    orderAboveHost();  // shown, not made key: the keys stay with the Plugin host
    if (first && gPlaced) {
      uiLogText("helper", "shown (not key)");
      logOrder("on the show");
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ if (gWanted) logOrder("300 ms after the show"); });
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
    if (gWanted) uiLogText("helper", "hidden");
    gWanted = false;
    resetRecovery();
    gFollower.reset();
    stopFollowing();
    // Hidden, the panel has no business with the keys: it stops being one that may take them, and if it has them they go back.
    gKeysWanted = false;
    // The window is hidden (closed, another Space, a modal of the host): a dialog for it does not stay on the screen alone.
    if (gOpenPanel) {
      uiLogText("helper", "hidden with a file dialog open: the dialog is cancelled");
      [gOpenPanel cancel:nil];
    }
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
      uiLogText("helper", std::string("a text field has the focus: the panel is key: ") + ([gPanel isKeyWindow] ? "yes" : "no"));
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

// ---- Commands from the test: `<file>.cmd`, one per line, run once and removed. What a person would do with the mouse and the keyboard, made
// as events of this process and sent to its own windows (no accessibility permission, no other program's window involved).
//   click TESTID                    a left click at the middle of the page's element that has data-testid TESTID
//   key FLAGS KEYCODE CHARS         a key down and up (FLAGS: letters c = command, s = shift, - = none) to the panel
//   dialog-give PATH                the dialog is cancelled and the page is given PATH as the chosen file (not through the dialog: the test says so)
//   dialog-cancel                   the dialog's Cancel
//   quiet 1|0                       the state sampling (and its capture of the panel's pixels) is off or on, so that it does not hold the main thread during a lag measurement
//   dialog-orphan                   the dialog is taken to be lost (a panel the system dropped); the real one is cancelled 6 s later
NSTimeInterval eventTime() { return [[NSProcessInfo processInfo] systemUptime]; }

int targetWindow() { return gOpenPanel ? static_cast<int>([gOpenPanel windowNumber]) : static_cast<int>([gPanel windowNumber]); }

void sendKey(NSEventModifierFlags flags, unsigned short code, NSString* chars) {
  for (BOOL down : {YES, NO}) {
    NSEvent* e = [NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp location:NSZeroPoint modifierFlags:flags timestamp:eventTime()
                              windowNumber:targetWindow() context:nil characters:chars charactersIgnoringModifiers:[chars lowercaseString]
                                 isARepeat:NO keyCode:code];
    [NSApp sendEvent:e];
  }
}

void sendClick(double x, double y) {
  NSView* v = pageView();
  if (!v) return;
  const NSPoint at = [v convertPoint:NSMakePoint(x, y) toView:nil];
  for (BOOL down : {YES, NO}) {
    NSEvent* e = [NSEvent mouseEventWithType:down ? NSEventTypeLeftMouseDown : NSEventTypeLeftMouseUp location:at modifierFlags:0 timestamp:eventTime()
                                windowNumber:static_cast<NSInteger>([gPanel windowNumber]) context:nil eventNumber:0 clickCount:1 pressure:down ? 1.0f : 0.0f];
    [NSApp sendEvent:e];
  }
}

void runCommand(const std::string& line) {
  const size_t space = line.find(' ');
  const std::string verb = line.substr(0, space), rest = space == std::string::npos ? "" : line.substr(space + 1);
  if (verb == "click" && gView) {
    gView->evaluateJavascript("(() => { const e = document.querySelector('[data-testid=\"" + rest + "\"]'); if (!e) return null; const r = e.getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()",
                              [rest](const std::string&, const choc::value::ValueView& result) {
      if (!result.isString()) { uiLogText("helper", "test: click " + rest + ": no such element"); return; }
      const auto point = choc::json::parse(std::string(result.getString()));
      uiLogText("helper", "test: click " + rest);
      sendClick(point[0].getWithDefault<double>(0), point[1].getWithDefault<double>(0));
    });
  } else if (verb == "key") {
    char flags[16] = {0}, chars[16] = {0};
    int code = 0;
    if (std::sscanf(rest.c_str(), "%15s %d %15s", flags, &code, chars) == 3) {
      NSEventModifierFlags f = 0;
      if (std::strchr(flags, 'c')) f |= NSEventModifierFlagCommand;
      if (std::strchr(flags, 's')) f |= NSEventModifierFlagShift;
      uiLogText("helper", "test: key " + rest);
      sendKey(f, static_cast<unsigned short>(code), [NSString stringWithUTF8String:chars]);
    }
  } else if (verb == "quiet") {
    gSampleQuiet = rest == "1";
  } else if (verb == "host-off") {
    gHostHiddenUntil = std::chrono::steady_clock::now() + std::chrono::milliseconds(std::atoi(rest.c_str()));
    uiLogText("helper", "test: the host's window is left out of the screen's list for " + rest + " ms");
  } else if (verb == "offspace") {
    gPretendOffSpace = std::atoi(rest.c_str());  // the panel stays in the list and is taken not to be on the active Space (a host window on all Spaces)
    uiLogText("helper", "test: the panel is taken not to be on the active Space: " + rest);
  } else if (verb == "strand") {
    gPretendStrand = std::atoi(rest.c_str());
    uiLogText("helper", "test: the panel is taken to be stranded until stage " + rest);
  } else if (verb == "stuck") {
    // Pretend the panel is occluded with nothing over it, until recovery stage N (1 to 3) has been done; 9: for ever; 0: not any more.
    gPretendStuck = std::atoi(rest.c_str());
    uiLogText("helper", "test: the panel is taken to be stuck until stage " + rest);
  } else if (verb == "dialog-give" && gOpenPanel) {
    gGiveURL = [NSURL fileURLWithPath:[NSString stringWithUTF8String:rest.c_str()]];
    [gOpenPanel cancel:nil];
  } else if (verb == "dialog-orphan" && gOpenPanel) {
    // The helper takes the dialog to be lost (it has no way to make the system lose a panel). The real panel stays on the screen and is cancelled
    // six seconds later: its late answer must be ignored, and must not close the dialog that was opened meanwhile.
    gPretendLost = true;
    NSOpenPanel* lost = gOpenPanel;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 6000 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ [lost cancel:nil]; });
  } else if (verb == "dialog-cancel" && gOpenPanel) {
    [gOpenPanel cancel:nil];
  }
}

void runTestCommands() {
  const char* file = std::getenv("OTOMANCER_GUI_TEST");
  if (!file || !*file) return;
  const std::string path = std::string(file) + ".cmd";
  FILE* in = std::fopen(path.c_str(), "rb");
  if (!in) return;
  std::string text;
  char buffer[4096];
  size_t n;
  while ((n = std::fread(buffer, 1, sizeof buffer, in)) > 0) text.append(buffer, n);
  std::fclose(in);
  std::remove(path.c_str());
  for (size_t from = 0; from < text.size();) {
    size_t end = text.find('\n', from);
    if (end == std::string::npos) end = text.size();
    if (end > from) runCommand(text.substr(from, end - from));
    from = end + 1;
  }
}

// The open dialog, as the system has it: null, or its window, level, whether it is visible and key.
std::string dialogState() {
  if (!gOpenPanel) return "null";
  const NSRect f = [gOpenPanel frame];
  return std::string("{\"window\":") + std::to_string([gOpenPanel windowNumber]) + ",\"visible\":" + ([gOpenPanel isVisible] ? "true" : "false") +
         ",\"key\":" + ([gOpenPanel isKeyWindow] ? "true" : "false") + ",\"level\":" + std::to_string(static_cast<int>([gOpenPanel level])) +
         ",\"hostWasActive\":" + (gHostWasActive ? "true" : "false") + ",\"previousPid\":" + std::to_string(gPreviousPid) + ",\"frame\":[" + std::to_string(static_cast<int>(f.origin.x)) + "," +
         std::to_string(static_cast<int>(f.origin.y)) + "," + std::to_string(static_cast<int>(f.size.width)) + "," + std::to_string(static_cast<int>(f.size.height)) + "]}";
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
                             ",\"middle\":\"" + middle + "\",\"controlColours\":" + std::to_string(control) + ",\"recoveries\":" + std::to_string(gRecoveryTotal) + ",\"gaveUp\":" + (gGaveUp ? "true" : "false") + ",\"panelsMade\":" + std::to_string(gPanelsMade) +
                             ",\"webviewInPanel\":" + ((pageView() && [pageView() window] == gPanel) ? "true" : "false") + ",\"dialogsOpened\":" +
                             std::to_string(gDialogsOpened) + ",\"lastDialog\":\"" + gLastDialog + "\",\"dialog\":" + dialogState();
  gView->evaluateJavascript(
      "JSON.stringify({visibility: document.visibilityState, frames: window.__otomancerFrames || 0, mounted: !!(document.getElementById('app') && "
      "document.getElementById('app').childElementCount), width: innerWidth, height: innerHeight, ua: navigator.userAgent, "
      "probe: window.__probe === undefined ? null : window.__probe, rects: (() => { const rects = {}; for (const e of document.querySelectorAll('[data-testid]')) { "
      "const r = e.getBoundingClientRect(); if (r.width > 0 && r.height > 0) rects[e.dataset.testid] = [r.x, r.y, r.width, r.height]; } return rects; })()})",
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
    uiLogText("helper", "started for host pid " + std::to_string(hostPid));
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
      uiLogText("helper", "the webview did not come up");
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

    installFilePicker();
    installEditMenu();

    gPanel = makePanel(NSMakeRect(100, 100, width, height));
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
      // A dialog that is not on the screen and has not answered for two seconds is lost (the page cannot ask for another while WebKit waits for this
      // one): given up on, and the page answered with no file.
      if (gOpenPanel && std::chrono::steady_clock::now() - gOpenedAt > std::chrono::seconds(2) && dialogIsGone()) {
        uiLogText("helper", "the file dialog is not on the screen and never answered: it is given up on");
        finishDialog(gOpenPanel, nil, "gone without an answer (not on the screen)");
      }
      if (!gPlaced || !gWanted || gHostWindow == 0) { gHostAbsentStamped = gHostAbsentLogged = false; return; }
      const auto windows = screenWindows();  // the one query of the tick
      std::vector<int> order;
      for (const ScreenWindow& w : windows) order.push_back(w.number);
      followFromList(windows);
      keepPanelAboveHost(order);
      recoverIfStuck(windows, order);
    }];
    // Another program's full-screen Space comes or goes: after a moment, a panel that is "visible" and not on the screen is ordered again.
    [[[NSWorkspace sharedWorkspace] notificationCenter] addObserverForName:NSWorkspaceActiveSpaceDidChangeNotification object:nil queue:nil
                                                                usingBlock:^(NSNotification*) {
      logOrder("the active Space changed");
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 300 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ afterSpaceChange(); });
      dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 800 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{ afterSpaceChange(); });  // a Space transition can take longer
    }];
    [[NSNotificationCenter defaultCenter] addObserverForName:NSWindowDidChangeOcclusionStateNotification object:nil queue:nil
                                                  usingBlock:^(NSNotification* note) { if (note.object == gPanel) occlusionChanged(); }];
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
    [NSTimer scheduledTimerWithTimeInterval:0.1 repeats:YES block:^(NSTimer*) { if (!gSampleQuiet) sampleState();
      runTestScript();
      runTestCommands(); }];
#endif
    [app run];
  }
  return 0;
}
