// macOS' MainThreadTimer: a CFRunLoopTimer on the run loop of the thread that starts it (the Plugin host's main thread, where CLAP calls the
// gui extension), in the common modes, so that it ticks while the host runs a menu, a drag or a modal panel as well as in its default mode.
// The run loop that already runs the host's windows delivers the ticks; the helper's panel needs nothing of it.
//
// What keeps a tick from reaching a Plugin that is gone: the tick lives in a `Core` that the timer object and the run loop's timer share. `stop`
// clears the function in it and invalidates the timer, so a timer the run loop still holds finds nothing to call, and nothing keeps a copy of
// the function (and of what it captured). `fire` takes a copy of the function before calling it, so a tick that stops, replaces or deletes its
// own timer is safe, and a flag keeps a tick from being called from inside a tick (a tick that runs the loop, as a modal dialog does).
//
// Not done, because nothing here could try it: pinning the module, so that a host that unloaded it with a timer still running would not leave
// the run loop a callback in unmapped code (Windows' timer does pin its module). `stop` is called by the controller's `destroy`, which every
// instance goes through (and `~MacTimer` after it) before its module can be unloaded.
#include <CoreFoundation/CoreFoundation.h>
#include <pthread.h>

#include <memory>
#include <mutex>
#include <utility>

#include "main_thread_timer.h"
#include "ui_log.h"

namespace otomancer {

namespace {

struct Core {
  std::mutex lock;  // `tick` is cleared by `stop`, which may be on another thread than the run loop's
  std::function<void()> tick;
  bool inTick = false;  // only the run loop's thread touches it

  void fire() {
    std::function<void()> copy;
    {
      std::lock_guard<std::mutex> guard(lock);
      if (!tick || inTick) return;
      copy = tick;
      inTick = true;
    }
    copy();
    inTick = false;
  }

  void clear() {
    std::function<void()> dropped;  // its destructor runs outside the lock: it may be anything
    std::lock_guard<std::mutex> guard(lock);
    dropped.swap(tick);
  }
};

// What the run loop's timer owns: a reference to the `Core`, let go when the timer is invalidated.
struct Holder {
  std::shared_ptr<Core> core;
};

void timerCallback(CFRunLoopTimerRef, void* info) {
  const std::shared_ptr<Core> core = static_cast<Holder*>(info)->core;  // a tick that stops the timer invalidates it, which frees the Holder
  core->fire();
}
void releaseHolder(const void* info) { delete static_cast<Holder*>(const_cast<void*>(info)); }

class MacTimer final : public MainThreadTimer {
 public:
  ~MacTimer() override { stop(); }

  bool start(uint32_t periodMs, std::function<void()> tick) override {
    stop();
    // CLAP calls the gui on the host's main thread. Any other thread's run loop is not run, so a timer made there would never tick: a window
    // that is silently dead. It is refused, so that `set_parent` fails and the log says why.
    if (!pthread_main_np()) {
      uiLog("own timer: not started, this is not the main thread (a run loop that is not run would never tick)");
      return false;
    }
    CFRunLoopRef loop = CFRunLoopGetCurrent();
    if (!loop || periodMs == 0) {
      uiLog("own timer: no run loop on this thread, or a period of 0");
      return false;
    }
    auto core = std::make_shared<Core>();
    core->tick = std::move(tick);
    CFRunLoopTimerContext context{};
    context.info = new Holder{core};
    context.release = releaseHolder;
    const CFTimeInterval period = periodMs / 1000.0;
    CFRunLoopTimerRef timer = CFRunLoopTimerCreate(kCFAllocatorDefault, CFAbsoluteTimeGetCurrent() + period, period, 0, 0, timerCallback, &context);
    if (!timer) {
      releaseHolder(context.info);
      uiLog("own timer: CFRunLoopTimerCreate failed");
      return false;
    }
    CFRunLoopAddTimer(loop, timer, kCFRunLoopCommonModes);
    core_ = std::move(core);
    timer_ = timer;
    uiLog("own timer: started period=%ums CFRunLoopTimer in the common modes of the main run loop", periodMs);
    return true;
  }

  void stop() override {
    if (!timer_) return;
    core_->clear();  // from here no tick reaches the function, and nothing keeps what it captured
    CFRunLoopTimerInvalidate(timer_);  // the run loop lets go of it; a callback in progress is finishing on its own thread
    CFRelease(timer_);
    timer_ = nullptr;
    core_.reset();
    uiLog("own timer: stopped");
  }

 private:
  std::shared_ptr<Core> core_;
  CFRunLoopTimerRef timer_ = nullptr;
};

}  // namespace

std::unique_ptr<MainThreadTimer> makeMainThreadTimer() { return std::make_unique<MacTimer>(); }

}  // namespace otomancer
