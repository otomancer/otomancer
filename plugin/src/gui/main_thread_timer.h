// The Plugin's own timer, for a host that offers no `clap.timer-support` (Bitwig on Windows is one; Windows and macOS have a platform timer, Linux has none): the window and the instance still have to
// talk, so the controller asks the platform for a timer that ticks on the thread that parents the window (docs/plugin-window.md, The timer).
// The host's own timer is used whenever the host has one; this is only the fallback.
#pragma once
#include <cstdint>
#include <functional>
#include <memory>

namespace otomancer {

// One per instance's window, on the main thread only: `start`, `stop` and the ticks are all on the thread that called `start`, whose message
// loop (Windows) or run loop (macOS), the host's, the one that already runs the webview or the windows, delivers them. A platform may refuse a
// `start` from a thread that is not the main one (macOS does: its run loop would never run).
class MainThreadTimer {
 public:
  virtual ~MainThreadTimer() = default;
  // Ticks every `periodMs` until `stop`, replacing a timer already running. False if the platform could not make one.
  virtual bool start(uint32_t periodMs, std::function<void()> tick) = 0;
  // After it returns on the timer's own thread, `tick` is never called again, even by a message already on its way. Harmless when nothing runs,
  // and harmless from `tick` (a tick may also delete the timer). From another thread: no tick begins once `stop` has returned, but a tick that had
  // begun may still be running on the timer's thread, and `stop` does not wait for it: whatever that tick uses must outlive it.
  // The function given to `start` is let go by `stop` (macOS: at once; Windows: with the timer's next `start` or destruction).
  virtual void stop() = 0;
};

// The platform's timer, or nullptr where it has none (Linux: its window has no message loop of its own to deliver one).
std::unique_ptr<MainThreadTimer> makeMainThreadTimer();

}  // namespace otomancer
