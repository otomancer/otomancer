// The shared part of the window: one per instance, on the main thread. Everything platform-specific is behind the WindowBackend, which
// may be missing (a platform whose backend could not be made, such as a webview runtime that is not installed): every entry point then says no.
#pragma once
#include <clap/clap.h>

#include <memory>

#include "main_thread_timer.h"
#include "ui_bridge.h"
#include "window_backend.h"
#include "window_size.h"

namespace otomancer {

class GuiController final : private WindowEvents {
 public:
  GuiController(const clap_host* host, UiBridge* bridge, std::unique_ptr<WindowBackend> backend, std::unique_ptr<MainThreadTimer> ownTimer = nullptr);
  ~GuiController();
  // The controller of a plugin that is being destroyed, which may be in the middle of its own tick (the host destroys it from a nested message loop
  // inside the tick's pump): the window is closed and the timers are stopped now, and the object is deleted when that tick has returned.
  void retire();

  bool isApiSupported(const char* api, bool floating) const;
  const char* api() const { return backend_ ? backend_->api() : nullptr; }
  bool create(const char* api, bool floating);
  void destroy();
  bool setParent(const clap_window* window);
  bool show();
  bool hide();
  bool setSize(uint32_t w, uint32_t h);
  void adjustSize(uint32_t* w, uint32_t* h) const;
  uint32_t width() const { return size_.width; }
  uint32_t height() const { return size_.height; }
  void onTimer(clap_id id);

 private:
  void fromPage(std::string_view line) override;
  void resized(WindowSize size) override;
  void scaled(double scale) override;
  void restarted() override;
  bool startTicks();
  void tick();
  void closeWindow();  // the instance is told the window is gone, once

  const clap_host* host_;
  UiBridge* bridge_;
  std::unique_ptr<WindowBackend> backend_;
  std::unique_ptr<MainThreadTimer> ownTimer_;  // the platform's, for a host with no timer support (nullptr where there is none)
  const clap_host_timer_support* timers_ = nullptr;
  const clap_host_gui* hostGui_ = nullptr;
  enum class TickSource { None, Host, Own };
  TickSource source_ = TickSource::None;  // who ticks the open window
  clap_id timerId_ = CLAP_INVALID_ID;      // the host's, while source_ is Host
  bool ticking_ = false;                   // a tick is running: another is not run inside it
  bool retired_ = false;                   // destroyed while a tick was running: that tick deletes it when it ends
  uint64_t generation_ = 0;                // the window now open; it changes whenever one is closed or opened, so a tick that was running for another stops
  WindowSize size_ = kDefaultWindowSize;  // physical pixels (see window_size.h)
  double scale_ = 1.0;
  WindowSize css_ = kDefaultWindowSize;  // the size the player chose, in CSS pixels: what is remembered (a scale change does not change it)
  bool resized_ = false;
  bool firstTick_ = true;     // the log says the first tick of a window, not every one
  bool firstMessage_ = true;  // ... and the first message of its page
  size_t pageMessages_ = 0, sentLines_ = 0;  // how many each way since the window opened (counted, never read: the log says them when it closes)
  bool open_ = false;  // a window is attached and has not gone away
};

}  // namespace otomancer
