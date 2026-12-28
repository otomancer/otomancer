// macOS: the window is a borderless panel in a helper process, kept over the Plugin host's view (ADR 0006, docs/plugin-window.md, macOS).
// This is the Plugin's side, in the Plugin host's process: it starts the helper, and every tick tells it where the host's view is on the
// screen and whether the panel may be shown (panel_protocol.h decides). The helper (helper_macos.mm) holds the webview and the panel,
// and keeps the panel directly above the host's window. Page messages travel as lines, as on Linux (helper_channel.h).
#import <AppKit/AppKit.h>

#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <string>

#include "helper_channel.h"
#include "panel_protocol.h"
#include "ui_log.h"
#include "window_backend.h"

namespace otomancer {

namespace {

using Clock = std::chrono::steady_clock;

class MacWindow final : public WindowBackend {
 public:
  ~MacWindow() override { detach(); }

  // Cocoa views are sized in points, which is also what the page's CSS pixels are on a Retina display: no scale to apply.
  const char* api() const override { return CLAP_WINDOW_API_COCOA; }

  bool attach(const clap_window* window, WindowSize size) override {
    detach();
    if (!window || std::strcmp(window->api, CLAP_WINDOW_API_COCOA) != 0 || !window->cocoa) return false;
    view_ = (__bridge NSView*)window->cocoa;
    const std::string errorFile = uiHelperErrorFile();  // empty where the folder cannot be written to: the helper starts all the same
    const bool started =
        channel_.start(helperPath(), {"--host-pid", std::to_string(getpid()), "--size", std::to_string(size.width), std::to_string(size.height)},
                       errorFile.empty() ? nullptr : errorFile.c_str());
    uiLogText("plugin", started ? "helper started for a window of " + std::to_string(size.width) + "x" + std::to_string(size.height) + " in host pid " +
                                  std::to_string(getpid())
                            : "the helper could not be started: " + helperPath());
    if (!started) {
      view_ = nil;
      return false;
    }
    startSize_ = size;
    restartedThisShow_ = false;
    wanted_ = false;
    lastFrame_.clear();
    lastSent_ = Clock::time_point{};
    shown_ = Shown::Unknown;
    hiddenReason_ = "?";
    seenSize_ = {0, 0};
    keysHeld_ = false;
    lastHeard_ = Clock::now();
    hangLimit_ = hangSeconds();
    return true;
  }

  void detach() override {
    if (channel_.reachable()) uiLogText("plugin", "window closed");
    giveBackKeys("the window closed");
    channel_.stop();
    view_ = nil;
  }

  bool show() override {
    wanted_ = true;
    restartedThisShow_ = false;
    shown_ = Shown::Unknown;  // said again at the next tick
    return channel_.reachable();
  }
  bool hide() override {
    giveBackKeys("the window was hidden");
    restartedThisShow_ = false;
    wanted_ = false;
    shown_ = Shown::Hidden;
    return channel_.command("hide\n");
  }
  // The host owns the view the panel follows: its size is what the panel takes, at the next tick.
  bool setSize(WindowSize) override { return channel_.reachable(); }

  void toPage(std::string_view line) override { channel_.append(line); }
  void flush() override { channel_.flush(); }

  WindowStatus pump(WindowEvents& events) override {
    const WindowStatus status = channel_.pump([&](std::string_view line) {
      lastHeard_ = Clock::now();
      fromHelper(events, line);
    });
    // A helper that says nothing, not even its heartbeat (one a second, from a timer that runs in the modal loops of a dialog too), for a
    // long time is stuck: a frozen panel must not stay over the DAW. It is ended, and the window is empty, as it is when a helper dies.
    if (status == WindowStatus::Open && restartRequested_) {
      restartRequested_ = false;
      if (restartHelper()) events.restarted();
    }
    if (status == WindowStatus::Open && Clock::now() - lastHeard_ > std::chrono::seconds(hangLimit_)) {
      uiLogText("plugin", "the helper said nothing for " + std::to_string(hangLimit_) + " s: it is stuck, and is ended");
      giveBackKeys("the helper is stuck");
      channel_.stop();
      return WindowStatus::Gone;
    }
    if (status == WindowStatus::Open && view_) follow(events);
    if (status == WindowStatus::Gone) uiLogText("plugin", "the helper ended on its own");
    return status;
  }

 private:
  enum class Shown { Unknown, Shown, Hidden };

  void fromHelper(WindowEvents& events, std::string_view line) {
    if (!line.empty() && line.front() == '{') {
      events.fromPage(line);
    } else if (line == "keys 1") {
      keysHeld_ = true;
    } else if (line == "restart-me") {
      restartRequested_ = true;  // done after the pump: the channel is being read now
    } else if (line == "dialog 1") {
      // The helper opens a file dialog (the page's file picker) and needs to be the active application for it to take the keyboard. From macOS 14
      // only the active application may hand activation over, and this is the Plugin host's process: it yields to the helper.
      uiLogText("plugin", "the helper opened a file dialog");
      if (@available(macOS 14.0, *)) {
        NSRunningApplication* helper = channel_.pid() > 0 ? [NSRunningApplication runningApplicationWithProcessIdentifier:channel_.pid()] : nil;
        if (helper) [NSApp yieldActivationToApplication:helper];
      }
    } else if (line == "dialog 0") {
      uiLogText("plugin", "the helper's file dialog is closed");
    } else if (line == "release-keys") {
      // A text field lost the focus and the panel has the keys: they go back to the host's window, which only this process can ask.
      giveBackKeys("a text field lost the focus");
    }  // "alive" is the heartbeat: hearing it is all it is for
  }

  // The helper says its panel stays occluded with nothing over it, after a reorder and a fresh panel: the window is closed and opened again, as the
  // owner does by hand (the one thing known to cure it): the helper is started anew, and its page gets the state from the Plugin when it says hello.
  // Once per show (a hide or a show makes it possible again), and never while a text field of the page has the keys.
  bool restartHelper() {
    if (!view_) return false;
    if (restartedThisShow_) {
      uiLogText("plugin", "the helper asks to be restarted again in the same show: not done");
      return false;
    }
    if (keysHeld_) {
      uiLogText("plugin", "the helper asks to be restarted while a text field has the keys: not done");
      return false;
    }
    restartedThisShow_ = true;
    const WindowSize size = seenSize_.width ? seenSize_ : startSize_;
    uiLogText("plugin", "the helper's panel stays occluded after a reorder and a fresh panel: the helper is restarted (once per show)");
    channel_.stop();
    const std::string errorFile = uiHelperErrorFile();
    if (!channel_.start(helperPath(), {"--host-pid", std::to_string(getpid()), "--size", std::to_string(size.width), std::to_string(size.height)},
                        errorFile.empty() ? nullptr : errorFile.c_str())) {
      uiLogText("plugin", "the helper could not be started again: " + helperPath());
      return false;
    }
    shown_ = Shown::Unknown;  // the new helper is told the frame and to show at the next tick
    lastFrame_.clear();
    lastSent_ = Clock::time_point{};
    lastHeard_ = Clock::now();
    return true;
  }

  // The keys go back to the host's window when the panel had them and is hidden, closed or gone.
  void giveBackKeys(const char* why) {
    if (!keysHeld_) return;
    keysHeld_ = false;
    NSWindow* w = [view_ window];
    if (!w) return;
    [w makeKeyWindow];
    uiLogText("plugin", std::string("keys given back to the host window (") + why + "): " + ([w isKeyWindow] ? "yes" : "no, the host window did not take them"));
  }

  // How long a helper may be silent: 20 s, or OTOMANCER_HELPER_HANG_SECONDS (tests), from 1 to 600.
  static int hangSeconds() {
    const char* value = std::getenv("OTOMANCER_HELPER_HANG_SECONDS");
    const int n = value ? std::atoi(value) : 0;
    return n >= 1 && n <= 600 ? n : 20;
  }

  // The host's view on the screen, every tick. Bitwig resizes its window without calling set_size, so the view's own size is what is reported.
  void follow(WindowEvents& events) {
    NSView* v = view_;
    NSWindow* w = [v window];
    const NSSize bounds = [v bounds].size;
    const WindowSize size = {static_cast<uint32_t>(std::lround(bounds.width)), static_cast<uint32_t>(std::lround(bounds.height))};
    if ((size.width != seenSize_.width || size.height != seenSize_.height) && size.width > 0 && size.height > 0) {
      if (seenSize_.width != 0) events.resized(size);
      seenSize_ = size;
    }

    panel::HostWindowState state{};
    state.windowVisible = w && [w isVisible];
    state.miniaturized = w && [w isMiniaturized];
    state.viewHidden = !w || [v isHiddenOrHasHiddenAncestor];
    state.onActiveSpace = !w || [w isOnActiveSpace];
    state.modalOpen = [NSApp modalWindow] != nil;
    state.sheetOpen = w && [w attachedSheet] != nil;
    std::string reason = panel::hiddenBecause(state);
    if (reason.empty() && !wanted_) reason = "the host has not asked to show it";
    if (reason != hiddenReason_) {
      hiddenReason_ = reason;
      uiLogText("plugin", reason.empty() ? "panel: shown" : "panel: hidden because " + reason);
    }
    if (!reason.empty()) {
      if (shown_ != Shown::Hidden) {
        channel_.command("hide\n");
        shown_ = Shown::Hidden;
        restartedThisShow_ = false;
      }
      return;
    }
    const NSRect onScreen = [w convertRectToScreen:[v convertRect:[v bounds] toView:nil]];
    const panel::Frame frame{static_cast<int>(std::lround(onScreen.origin.x)), static_cast<int>(std::lround(onScreen.origin.y)),
                             std::max(1, static_cast<int>(std::lround(onScreen.size.width))),
                             std::max(1, static_cast<int>(std::lround(onScreen.size.height))), static_cast<int>([w windowNumber]),
                             static_cast<int>([w level])};
    const std::string line = panel::formatFrame(frame);
    const auto now = Clock::now();
    // On a change, and once a second anyway (a helper that started late, a screen that came back).
    if (line != lastFrame_ || now - lastSent_ > std::chrono::seconds(1)) {
      channel_.command(line.c_str());
      lastFrame_ = line;
      lastSent_ = now;
    }
    if (shown_ != Shown::Shown) {
      channel_.command("show\n");
      shown_ = Shown::Shown;
    }
  }

  HelperChannel channel_;
  NSView* view_ = nil;  // the host's view; let go in `detach`
  bool wanted_ = false;
  Shown shown_ = Shown::Unknown;
  std::string hiddenReason_ = "?";
  std::string lastFrame_;
  Clock::time_point lastSent_{};
  WindowSize seenSize_{0, 0};
  WindowSize startSize_{0, 0};
  bool restartRequested_ = false;
  bool restartedThisShow_ = false;
  bool keysHeld_ = false;  // the panel has the keys (a text field has the focus)
  Clock::time_point lastHeard_{};
  int hangLimit_ = 20;
};

}  // namespace

std::unique_ptr<WindowBackend> makeWindowBackend() { return std::make_unique<MacWindow>(); }
bool windowAvailable() { return true; }

}  // namespace otomancer
