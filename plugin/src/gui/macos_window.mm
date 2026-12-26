// macOS: the window is a borderless panel in a helper process, kept over the Plugin host's view (ADR 0006, docs/plugin-window.md, macOS).
// This is the Plugin's side, in the Plugin host's process: it starts the helper, and every tick tells it where the host's view is on the
// screen and whether the panel may be shown (panel_protocol.h decides). The helper (helper_macos.mm) holds the webview and the panel,
// and keeps the panel directly above the host's window. Page messages travel as lines, as on Linux (helper_channel.h).
#import <AppKit/AppKit.h>

#include <unistd.h>

#include <algorithm>
#include <chrono>
#include <cmath>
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
    const std::string log = uiLogFolder().empty() ? std::string() : (uiLogFolder() / "ui-helper.err").string();
    if (!uiLogFolder().empty()) {
      std::error_code ec;
      std::filesystem::create_directories(uiLogFolder(), ec);
    }
    const bool started =
        channel_.start(helperPath(), {"--host-pid", std::to_string(getpid()), "--size", std::to_string(size.width), std::to_string(size.height)},
                       log.empty() ? nullptr : log.c_str());
    uiLog("plugin", started ? "helper started for a window of " + std::to_string(size.width) + "x" + std::to_string(size.height) + " in host pid " +
                                  std::to_string(getpid())
                            : "the helper could not be started: " + helperPath());
    if (!started) {
      view_ = nil;
      return false;
    }
    wanted_ = false;
    lastFrame_.clear();
    lastSent_ = Clock::time_point{};
    shown_ = Shown::Unknown;
    hiddenReason_ = "?";
    seenSize_ = {0, 0};
    return true;
  }

  void detach() override {
    if (channel_.reachable()) uiLog("plugin", "window closed");
    channel_.stop();
    view_ = nil;
  }

  bool show() override {
    wanted_ = true;
    shown_ = Shown::Unknown;  // said again at the next tick
    return channel_.reachable();
  }
  bool hide() override {
    wanted_ = false;
    shown_ = Shown::Hidden;
    return channel_.command("hide\n");
  }
  // The host owns the view the panel follows: its size is what the panel takes, at the next tick.
  bool setSize(WindowSize) override { return channel_.reachable(); }

  void toPage(std::string_view line) override { channel_.append(line); }
  void flush() override { channel_.flush(); }

  WindowStatus pump(WindowEvents& events) override {
    const WindowStatus status = channel_.pump([&](std::string_view line) { fromHelper(events, line); });
    if (status == WindowStatus::Open && view_) follow(events);
    if (status == WindowStatus::Gone) uiLog("plugin", "the helper ended on its own");
    return status;
  }

 private:
  enum class Shown { Unknown, Shown, Hidden };

  void fromHelper(WindowEvents& events, std::string_view line) {
    if (!line.empty() && line.front() == '{') {
      events.fromPage(line);
    } else if (line == "release-keys") {
      // A text field lost the focus and the panel has the keys: they go back to the host's window, which only this process can ask.
      NSWindow* w = [view_ window];
      if (w && ![w isKeyWindow]) {
        [w makeKeyWindow];
        uiLog("plugin", std::string("keys given back to the host window: ") + ([w isKeyWindow] ? "yes" : "no, the host window did not take them"));
      }
    }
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
      uiLog("plugin", reason.empty() ? "panel: shown" : "panel: hidden because " + reason);
    }
    if (!reason.empty()) {
      if (shown_ != Shown::Hidden) {
        channel_.command("hide\n");
        shown_ = Shown::Hidden;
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
};

}  // namespace

std::unique_ptr<WindowBackend> makeWindowBackend() { return std::make_unique<MacWindow>(); }
bool windowAvailable() { return true; }

}  // namespace otomancer
