// macOS' MainThreadTimer (plugin/src/gui/main_thread_timer.h, docs/plugin-window.md, The timer), on its own, through the seam: the Plugin's timer
// for a host with no `clap.timer-support`. It needs the main run loop and no window server. What the Plugin relies on: ticks come on the
// thread that started the timer, in whatever mode of its run loop is a common one (a menu, a drag and a modal panel run others); after `stop`
// not one more tick comes and the tick's function is let go; a tick may stop its own timer or delete it; ticks are never nested; each timer
// is its own.
#include <CoreFoundation/CoreFoundation.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <functional>
#include <memory>
#include <thread>

#include "check.h"
#include "main_thread_timer.h"

using namespace otomancer;
using Clock = std::chrono::steady_clock;

namespace {

// The run loop of this thread, in `mode`, for `seconds`.
void runFor(double seconds, CFStringRef mode = kCFRunLoopDefaultMode) {
  const auto until = Clock::now() + std::chrono::milliseconds(static_cast<int>(seconds * 1000));
  while (Clock::now() < until) CFRunLoopRunInMode(mode, 0.005, false);
}

void testThereIsATimerAndItTicksOnTheMainThreadsRunLoop() {
  auto timer = makeMainThreadTimer();
  CHECK(timer != nullptr);  // where the host offers no timer, this is what the window is driven by
  if (!timer) return;
  int ticks = 0;
  std::thread::id where;
  CHECK(timer->start(10, [&] {
    ++ticks;
    where = std::this_thread::get_id();
  }));
  CHECK(ticks == 0);  // nothing runs until the loop does: no tick from inside `start`
  runFor(0.35);
  CHECK(ticks >= 8 && ticks <= 40);
  CHECK(where == std::this_thread::get_id());
  timer->stop();
}

void testItTicksInAnyCommonModeAndNotInOthers() {
  CFStringRef tracking = CFSTR("OtomancerTestTrackingMode");  // what a drag, a menu or a modal panel runs the loop in
  CFRunLoopAddCommonMode(CFRunLoopGetCurrent(), tracking);
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  int ticks = 0;
  CHECK(timer->start(10, [&] { ++ticks; }));
  runFor(0.3, tracking);
  CHECK(ticks >= 6);
  // A mode that is not a common one does not tick it: the run loop's own rule (only the common modes are the ones the host's window lives in).
  const int before = ticks;
  runFor(0.1, CFSTR("OtomancerTestPrivateMode"));
  CHECK(ticks == before);
  timer->stop();
}

void testAfterStopNoTickComesAndTheTicksFunctionIsLetGo() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  auto owner = std::make_shared<int>(0);  // what the instance is: the tick must not be able to reach it once the timer is stopped
  std::weak_ptr<int> watch = owner;
  CHECK(timer->start(5, [owner] { ++*owner; }));
  runFor(0.1);
  CHECK(*owner > 0);
  timer->stop();
  owner.reset();
  CHECK(watch.expired());  // the timer kept no copy of the tick's function
  runFor(0.2);
  CHECK(watch.expired());
  timer->stop();  // twice is harmless
  auto none = makeMainThreadTimer();
  none->stop();  // so is a timer that never started
}

void testADeletedTimerTicksNoMore() {
  int ticks = 0;
  {
    auto timer = makeMainThreadTimer();
    if (!timer) {
    CHECK(false);
    return;
  }
    CHECK(timer->start(5, [&] { ++ticks; }));
    runFor(0.1);
  }
  const int at = ticks;
  CHECK(at > 0);
  runFor(0.2);
  CHECK(ticks == at);
}

void testStartingAgainReplacesTheRunningTimer() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  int first = 0, second = 0;
  CHECK(timer->start(5, [&] { ++first; }));
  runFor(0.05);
  CHECK(timer->start(5, [&] { ++second; }));
  const int firstAt = first;
  runFor(0.15);
  CHECK(first == firstAt && second > 0);
  timer->stop();
}

void testATickMayStopItsOwnTimer() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  int ticks = 0;
  MainThreadTimer* raw = timer.get();
  CHECK(timer->start(5, [&] {
    ++ticks;
    raw->stop();
  }));
  runFor(0.2);
  CHECK(ticks == 1);
}

void testATickMayDeleteItsOwnTimer() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  int ticks = 0;
  CHECK(timer->start(5, [&] {
    ++ticks;
    timer.reset();  // the controller is deleted inside its own tick, and its timer with it: nothing of it is used after
    ticks += 100;
  }));
  runFor(0.2);
  CHECK(ticks == 101 && timer == nullptr);
}

void testTicksAreNeverNestedEvenWhenATickRunsTheLoop() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  int depth = 0, deepest = 0, ticks = 0;
  CHECK(timer->start(5, [&] {
    ++ticks;
    ++depth;
    deepest = std::max(deepest, depth);
    runFor(0.05);  // the webview's pump, a modal file dialog: the loop runs inside the tick, and the timer is due again
    --depth;
  }));
  runFor(0.4);
  timer->stop();
  CHECK(ticks >= 2);
  CHECK(deepest == 1);
}

void testEachTimerIsItsOwnAndStoppingOneLeavesTheOther() {
  auto a = makeMainThreadTimer(), b = makeMainThreadTimer();
  if (!a || !b) {
    CHECK(false);
    return;
  }
  int ticksA = 0, ticksB = 0;
  CHECK(a->start(5, [&] { ++ticksA; }));
  CHECK(b->start(5, [&] { ++ticksB; }));
  runFor(0.1);
  CHECK(ticksA > 0 && ticksB > 0);
  a->stop();
  const int atA = ticksA, atB = ticksB;
  runFor(0.15);
  CHECK(ticksA == atA);
  CHECK(ticksB > atB);
  b->stop();
}

void testStoppingFromAnotherThreadIsSafeAndFinal() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  std::atomic<int> ticks{0};
  CHECK(timer->start(5, [&] { ++ticks; }));
  runFor(0.05);
  std::thread([&] { timer->stop(); }).join();
  const int at = ticks;
  runFor(0.2);
  CHECK(ticks == at);
}

// A thread that is not the main one has no run loop that runs, so a timer started there would tick never and leave a dead window: it is refused
// (and the controller then refuses `set_parent` and logs why).
void testAStartOffTheMainThreadIsRefused() {
  auto timer = makeMainThreadTimer();
  if (!timer) {
    CHECK(false);
    return;
  }
  bool started = true;
  int ticks = 0;
  std::thread([&] { started = timer->start(5, [&] { ++ticks; }); }).join();
  CHECK(!started);
  runFor(0.1);
  CHECK(ticks == 0);
}

}  // namespace

int main() {
  testAStartOffTheMainThreadIsRefused();
  testThereIsATimerAndItTicksOnTheMainThreadsRunLoop();
  testItTicksInAnyCommonModeAndNotInOthers();
  testAfterStopNoTickComesAndTheTicksFunctionIsLetGo();
  testADeletedTimerTicksNoMore();
  testStartingAgainReplacesTheRunningTimer();
  testATickMayStopItsOwnTimer();
  testATickMayDeleteItsOwnTimer();
  testTicksAreNeverNestedEvenWhenATickRunsTheLoop();
  testEachTimerIsItsOwnAndStoppingOneLeavesTheOther();
  testStoppingFromAnotherThreadIsSafeAndFinal();
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("macos main thread timer test passed");
  return 0;
}
