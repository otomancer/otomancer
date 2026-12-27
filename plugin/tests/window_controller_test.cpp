// The part of the Plugin's window that every platform shares (docs/plugin-window.md, Platforms): the controller that sits between the
// CLAP gui and timer extensions, the UI bridge and a platform's WindowBackend. The backend here is a fake, so this runs on the three OSs
// with no window, no helper process and no webview.
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <memory>
#include <string>
#include <vector>

#include "check.h"
#include "gui.h"
#include "gui_controller.h"
#include "instrument.h"
#include "library_folder.h"
#include "main_thread_timer.h"
#include "ui_bridge.h"
#include "ui_log.h"
#include "window_message.h"

#if defined(_WIN32)
#include <process.h>
static int processId() { return _getpid(); }
#else
#include <unistd.h>
static int processId() { return static_cast<int>(getpid()); }
#endif

using namespace otomancer;

namespace {

// What the test sees and scripts of the platform's window.
struct Script {
  std::vector<std::string> pageSays;     // lines the page will write, delivered by the next pump
  std::vector<std::string> toPage;       // every line the controller sent the page
  WindowStatus status = WindowStatus::Open;  // what the next pumps report
  const int* closedCalls = nullptr;      // how many times the instance was told the window is gone (UiBridge::closed)
  std::vector<int> closedAtDetach;       // that count, each time the backend was detached: the instance must be told first
  int flushes = 0;
  bool hostResized = false;              // the next pump reports the host's window at `hostSize`
  WindowSize hostSize{0, 0};
  WindowSize attachedAt{0, 0};
  int attaches = 0, detaches = 0, pumps = 0;
  bool attachWorks = true;
  WindowSize lastSetSize{0, 0};
  double scale = 1.0;                    // the display's scale, as the platform reports it
  std::function<void()> onPump;          // runs inside the next pumps: what a modal loop or a nested message loop does
  double scaleChange = 0;                // the next pump reports the display's scale as this (0: no change)
};

class FakeBackend : public WindowBackend {
 public:
  explicit FakeBackend(Script& script) : s_(script) {}
  const char* api() const override { return "fake-api"; }
  double scale() const override { return s_.scale; }
  bool attach(const clap_window*, WindowSize size) override {
    if (!s_.attachWorks) return false;
    ++s_.attaches;
    s_.attachedAt = size;
    s_.status = WindowStatus::Open;
    return true;
  }
  void detach() override {
    ++s_.detaches;
    s_.closedAtDetach.push_back(s_.closedCalls ? *s_.closedCalls : -1);
  }
  bool show() override { return true; }
  bool hide() override { return true; }
  bool setSize(WindowSize size) override {
    s_.lastSetSize = size;
    return true;
  }
  void toPage(std::string_view line) override { s_.toPage.emplace_back(line); }
  void flush() override { ++s_.flushes; }
  WindowStatus pump(WindowEvents& events) override {
    ++s_.pumps;
    if (s_.onPump) s_.onPump();
    for (const std::string& line : s_.pageSays) events.fromPage(line);
    s_.pageSays.clear();
    if (s_.scaleChange > 0) events.scaled(s_.scaleChange);
    s_.scaleChange = 0;
    if (s_.hostResized) events.resized(s_.hostSize);
    s_.hostResized = false;
    return s_.status;
  }

 private:
  Script& s_;
};

// The platform's own timer, driven by the test: `tick` is what the platform's message loop would deliver.
struct OwnTimerLog {
  int starts = 0, stops = 0;
  uint32_t period = 0;
  bool works = true;
  bool running = false;
  std::function<void()> tick;
  void fire() {  // a tick that arrives only while the timer runs, as a stopped one never delivers
    if (running && tick) tick();
  }
};

class FakeOwnTimer : public MainThreadTimer {
 public:
  explicit FakeOwnTimer(OwnTimerLog& log) : l_(log) {}
  ~FakeOwnTimer() override { stop(); }
  bool start(uint32_t periodMs, std::function<void()> tick) override {
    if (!l_.works) return false;
    ++l_.starts;
    l_.period = periodMs;
    l_.tick = std::move(tick);
    l_.running = true;
    return true;
  }
  void stop() override {
    if (!l_.running) return;
    ++l_.stops;
    l_.running = false;
  }

 private:
  OwnTimerLog& l_;
};

// A host with timer support, and what it was asked.
struct FakeHost {
  clap_host host{};
  clap_host_timer_support timer{};
  clap_host_gui gui{};
  std::vector<WindowSize> resizeRequests;
  bool acceptsResize = true;
  bool offersTimer = true;
  int registered = 0, unregistered = 0;
  clap_id id = 5;
  FakeHost() {
    host.host_data = this;
    host.get_extension = [](const clap_host* h, const char* ext) -> const void* {
      auto* self = static_cast<FakeHost*>(h->host_data);
      if (std::string(ext) == CLAP_EXT_GUI) return &self->gui;
      return self->offersTimer && std::string(ext) == CLAP_EXT_TIMER_SUPPORT ? &self->timer : nullptr;
    };
    gui.request_resize = [](const clap_host* h, uint32_t w, uint32_t hh) {
      auto* self = static_cast<FakeHost*>(h->host_data);
      self->resizeRequests.push_back({w, hh});
      return self->acceptsResize;
    };
    timer.register_timer = [](const clap_host* h, uint32_t, clap_id* id) {
      auto* self = static_cast<FakeHost*>(h->host_data);
      ++self->registered;
      *id = self->id;
      return true;
    };
    timer.unregister_timer = [](const clap_host* h, clap_id) {
      ++static_cast<FakeHost*>(h->host_data)->unregistered;
      return true;
    };
  }
};

// The Instrument is large: a Rig lives on the heap (`std::make_unique<Rig>()`), never on the stack.
struct Rig {
  Script script;
  OwnTimerLog ownTimer;
  FakeHost host;
  Instrument instrument;
  int closedCalls = 0;  // UiBridge::closed asks the host to flush: that is how the test sees the instance told
  UiBridge bridge{instrument, [this] {
                    UiBridge::Hooks hooks;
                    hooks.requestFlush = [this] { ++closedCalls; };
                    return hooks;
                  }()};
  std::unique_ptr<GuiController> gui;
  explicit Rig(bool withBackend = true, bool withOwnTimer = false) {
    script.closedCalls = &closedCalls;
    gui = std::make_unique<GuiController>(&host.host, &bridge, withBackend ? std::make_unique<FakeBackend>(script) : nullptr,
                                          withOwnTimer ? std::make_unique<FakeOwnTimer>(ownTimer) : nullptr);
  }
  void open() {
    CHECK(gui->create("fake-api", false));
    const clap_window window{"fake-api", {}};
    CHECK(gui->setParent(&window));
  }
};

const std::filesystem::path kDataHome = std::filesystem::temp_directory_path() / ("otomancer_window_controller_test_" + std::to_string(processId()));

// The per-user folder is the test's own, on every OS: never the developer's.
void useOwnDataFolder() {
#if defined(_WIN32)
  _putenv_s("APPDATA", kDataHome.string().c_str());
#elif defined(__APPLE__)
  setenv("HOME", kDataHome.c_str(), 1);
#else
  setenv("XDG_DATA_HOME", kDataHome.c_str(), 1);
#endif
}

}  // namespace

static void testOnlyTheBackendsApiIsSupportedAndNeverFloating() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  CHECK(r.gui->isApiSupported("fake-api", false));
  CHECK(!r.gui->isApiSupported("fake-api", true));
  CHECK(!r.gui->isApiSupported("x11", false));
  CHECK(!r.gui->isApiSupported(nullptr, false));
  CHECK(!r.gui->create("x11", false));
}

static void testWithoutTimerSupportThereIsNoWindow() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.host.offersTimer = false;  // the instance and the window could not talk
  CHECK(!r.gui->create("fake-api", false));
}

// --- a host with no timer support (Bitwig on Windows): the platform's own timer drives the window ---

static void testAHostWithNoTimerSupportStillGetsAWindowDrivenByTheOwnTimer() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  CHECK(r.script.attaches == 1);
  CHECK(r.host.registered == 0);  // nothing was asked of the host's timer
  CHECK(r.ownTimer.starts == 1 && r.ownTimer.period == 16);
  r.script.pageSays = {R"({"t":"hello"})"};
  r.ownTimer.fire();  // a tick of the platform's, not the host's
  CHECK(r.script.pumps == 1);
  CHECK(!r.script.toPage.empty());  // the instance answered the page's hello
  r.gui->destroy();
  CHECK(r.ownTimer.stops == 1);
  const int pumps = r.script.pumps;
  r.ownTimer.fire();
  CHECK(r.script.pumps == pumps);  // never a tick after destroy
}

static void testAHostWithNoTimerSupportAndNoOwnTimerStillHasNoWindow() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.host.offersTimer = false;
  CHECK(!r.gui->create("fake-api", false));
}

static void testTheHostsTimerIsUsedWhenTheHostOffersOne() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.open();
  CHECK(r.host.registered == 1);
  CHECK(r.ownTimer.starts == 0);
  r.gui->destroy();
  CHECK(r.host.unregistered == 1);
}

static void testAHostTimerThatCannotBeRegisteredFallsBackToTheOwnTimer() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.timer.register_timer = [](const clap_host*, uint32_t, clap_id*) { return false; };
  r.open();
  CHECK(r.ownTimer.starts == 1);
  r.ownTimer.fire();
  CHECK(r.script.pumps == 1);
}

static void testAnOwnTimerThatCannotStartFailsSetParentAndLeavesNoWindow() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.ownTimer.works = false;
  CHECK(r.gui->create("fake-api", false));
  const clap_window window{"fake-api", {}};
  CHECK(!r.gui->setParent(&window));
  CHECK(r.script.detaches >= 1);  // the window attached for it is closed again
  CHECK(!r.gui->show());
}

static void testATickWhileATickIsRunningIsNotRunInsideIt() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  r.script.onPump = [&] { r.ownTimer.fire(); };  // the webview pumps messages inside a tick: the next WM_TIMER arrives there
  r.ownTimer.fire();
  CHECK(r.script.pumps == 1);
  r.script.onPump = nullptr;
  r.ownTimer.fire();
  CHECK(r.script.pumps == 2);  // and the guard is released afterwards
}

static void testTheWindowDestroyedInsideATickIsNotUsedAgainByThatTick() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  bool once = true;
  r.script.onPump = [&] {  // a modal loop in the tick lets the host destroy the window
    if (once) once = false, r.gui->destroy();
  };
  r.script.pageSays = {R"({"t":"hello"})"};
  r.ownTimer.fire();
  CHECK(r.script.flushes == 0);  // nothing was sent to a window that was closed meanwhile
  CHECK(r.ownTimer.stops == 1);
}

static void testTheWholeControllerDestroyedInsideATickIsNotTouchedAfterIt() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  bool once = true;
  r.script.onPump = [&] {  // plugin.destroy from a nested message loop inside the tick
    if (once) once = false, destroyGui(r.gui.release());
  };
  r.script.pageSays = {R"({"t":"hello"})"};
  r.ownTimer.fire();  // under AddressSanitizer a tick that touches the freed controller is an error
  CHECK(r.ownTimer.stops == 1 && !r.ownTimer.running);  // the window is closed and the timer is stopped, at once
  CHECK(r.script.detaches >= 1);
  CHECK(r.script.flushes == 0);
}

static void testTheHostsTimerIsUnregisteredWhenTheControllerIsDestroyedInsideATick() {
  auto rp = std::make_unique<Rig>(true, false);
  Rig& r = *rp;
  r.open();
  bool once = true;
  r.script.onPump = [&] {
    if (once) once = false, destroyGui(r.gui.release());
  };
  r.gui->onTimer(5);
  CHECK(r.host.unregistered == 1);
}

static void testAWindowReplacedInsideATickIsNotClosedByTheOldTick() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  bool once = true;
  r.script.onPump = [&] {  // the host destroys the window and parents a new one while the old tick's pump runs a nested loop
    if (!once) return;
    once = false;
    r.gui->destroy();
    const clap_window window{"fake-api", {}};
    CHECK(r.gui->setParent(&window));
    r.script.status = WindowStatus::Gone;  // what the old window's pump reports
  };
  const int closedBefore = r.closedCalls;
  r.ownTimer.fire();
  CHECK(r.ownTimer.running);  // the new window is open and has its timer
  CHECK(r.closedCalls == closedBefore + 1);  // the instance was told once: for the window that was destroyed, not for the new one
  r.script.status = WindowStatus::Open;
  r.script.pumps = 0;
  r.ownTimer.fire();
  CHECK(r.script.pumps == 1);  // and it still ticks
}

static void testSeveralInstancesEachHaveATimerOfTheirOwn() {
  auto a = std::make_unique<Rig>(true, true);
  auto b = std::make_unique<Rig>(true, true);
  a->host.offersTimer = b->host.offersTimer = false;
  a->open();
  b->open();
  a->ownTimer.fire();
  CHECK(a->script.pumps == 1 && b->script.pumps == 0);
  a->gui->destroy();
  b->ownTimer.fire();
  CHECK(b->script.pumps == 1);  // the other one goes on
}

static void testTheWindowThatWentAwayStopsTheOwnTimerAndAReopenedOneStartsItAgain() {
  auto rp = std::make_unique<Rig>(true, true);
  Rig& r = *rp;
  r.host.offersTimer = false;
  r.open();
  r.script.status = WindowStatus::Gone;
  r.ownTimer.fire();
  CHECK(!r.ownTimer.running);
  r.script.status = WindowStatus::Open;
  const clap_window window{"fake-api", {}};
  CHECK(r.gui->setParent(&window));
  CHECK(r.ownTimer.running && r.ownTimer.starts == 2);
  r.ownTimer.fire();
  CHECK(r.script.pumps == 2);
}

static void testTheWindowOpensAtTheDefaultSizeAndTheTimerRuns() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  CHECK(r.script.attaches == 1);
  CHECK(r.script.attachedAt.width == 960 && r.script.attachedAt.height == 600);
  CHECK(r.host.registered == 1);
  r.gui->onTimer(5);
  CHECK(r.script.pumps == 1);  // each tick asks the backend for what the page said
  CHECK(r.script.flushes == 1);  // and lets it send what it was handed
  r.gui->destroy();
  CHECK(r.host.unregistered == 1);
  CHECK(r.script.detaches >= 1);
}

static void testAHelloFromThePageIsAnsweredWithTheStateOnTheNextTick() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  r.script.pageSays = {R"({"t":"hello"})"};
  r.gui->onTimer(5);
  bool state = false;
  for (const std::string& line : r.script.toPage) state = state || line.find("\"state\"") != std::string::npos;
  CHECK(state);
}

static void testATickOfAnotherTimerDoesNothing() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  const int before = r.script.pumps;
  r.gui->onTimer(99);
  CHECK(r.script.pumps == before);
}

static void testAWindowThatWentAwayIsLeftAloneUntilTheHostParentsAgain() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  r.script.status = WindowStatus::Gone;
  r.gui->onTimer(5);
  const int pumps = r.script.pumps;
  r.gui->onTimer(5);
  CHECK(r.script.pumps == pumps);  // nothing more is asked of it
  const clap_window window{"fake-api", {}};
  CHECK(r.gui->setParent(&window));
  CHECK(r.script.attaches == 2);
  r.gui->onTimer(5);
  CHECK(r.script.pumps == pumps + 1);
}

static void testAParentThatCannotBeUsedFailsAndNeedsNoWindow() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.script.attachWorks = false;
  CHECK(r.gui->create("fake-api", false));
  const clap_window window{"fake-api", {}};
  CHECK(!r.gui->setParent(&window));
  CHECK(!r.gui->setParent(nullptr));
  r.gui->onTimer(5);  // no window: nothing to pump
  CHECK(r.script.pumps == 0);
}

static void testTheWindowHasAMinimumSize() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  uint32_t w = 100, h = 100;
  r.gui->adjustSize(&w, &h);
  CHECK(w == 800 && h == 480);
  w = 1400, h = 900;
  r.gui->adjustSize(&w, &h);
  CHECK(w == 1400 && h == 900);
}

static void testTheWindowReopensAtTheLastSizeOnThisMachine() {
  std::filesystem::remove_all(kDataHome);
  const std::filesystem::path file = userDataFolder() / "window.json";
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.open();
    r.gui->destroy();
    CHECK(!std::filesystem::exists(file));  // nothing resized, nothing written
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.open();
    CHECK(r.gui->setSize(1234, 777));  // the Plugin host resizes it
    CHECK(r.script.lastSetSize.width == 1234 && r.script.lastSetSize.height == 777);
    r.gui->destroy();
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    CHECK(r.gui->create("fake-api", false));
    CHECK(r.gui->width() == 1234 && r.gui->height() == 777);
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;  // a size below the minimum is saved as the minimum
    r.open();
    r.gui->setSize(10, 10);
    r.gui->destroy();
    auto againp = std::make_unique<Rig>();
  Rig& again = *againp;
    again.gui->create("fake-api", false);
    CHECK(again.gui->width() == 800 && again.gui->height() == 480);
  }
}

static void testASizeTheHostChangedWithoutAskingIsKeptEvenIfReportedJustBeforeTheEnd() {
  std::filesystem::remove_all(kDataHome);
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.open();
    r.script.hostResized = true;  // reported by the last pump, the one `destroy` makes
    r.script.hostSize = {1111, 650};
    r.gui->destroy();
  }
  auto againp = std::make_unique<Rig>();
  Rig& again = *againp;
  again.gui->create("fake-api", false);
  CHECK(again.gui->width() == 1111 && again.gui->height() == 650);
}

static void testTheInstanceIsToldTheWindowIsGoneBeforeTheBackendIsClosed() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  CHECK(r.closedCalls == 0);
  r.gui->destroy();
  CHECK(r.closedCalls == 1);
  CHECK(!r.script.closedAtDetach.empty() && r.script.closedAtDetach.back() == 1);  // told first: the backend may take a while to close
  r.gui->destroy();
  CHECK(r.closedCalls == 1);  // once
}

static void testANewParentClosesTheWindowItReplaces() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  const clap_window window{"fake-api", {}};
  CHECK(r.gui->setParent(&window));
  CHECK(r.closedCalls == 1);  // the first window ended
  CHECK(r.script.closedAtDetach.back() == 1);  // the instance was told before the backend replaced its window
  CHECK(r.script.attaches == 2);
}

static void testAWindowTheBackendReportsGoneIsReportedToTheInstanceOnce() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  r.script.status = WindowStatus::Gone;
  r.gui->onTimer(5);
  CHECK(r.closedCalls == 1);
  CHECK(r.script.flushes == 0);  // nothing is sent to a window that is gone
  r.gui->destroy();
  CHECK(r.closedCalls == 1);
}

static void testAWindowTheBackendCannotReachIsLeftAloneUntilTheEnd() {
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();
  r.script.status = WindowStatus::Unreachable;  // its channel broke, but the window may still be there
  r.script.pageSays = {R"({"t":"hello"})"};
  const int detachesBefore = r.script.detaches;
  r.gui->onTimer(5);
  CHECK(r.closedCalls == 0);  // not told yet: closing means waiting for the window
  CHECK(r.script.detaches == detachesBefore);
  CHECK(r.script.toPage.empty() && r.script.flushes == 0);
  r.gui->destroy();
  CHECK(r.closedCalls == 1);
  CHECK(r.script.closedAtDetach.back() == 1);
}

static void testWithNoBackendEveryEntryPointIsSafeAndSaysNo() {
  auto rp = std::make_unique<Rig>(false);  // a platform whose backend could not be made (a missing webview runtime)
  Rig& r = *rp;
  const clap_window window{"fake-api", {}};
  CHECK(!r.gui->isApiSupported("fake-api", false));
  CHECK(r.gui->api() == nullptr);
  CHECK(!r.gui->create("fake-api", false));
  CHECK(!r.gui->setParent(&window));
  CHECK(!r.gui->show());
  CHECK(!r.gui->hide());
  CHECK(r.gui->setSize(900, 600));
  r.gui->onTimer(5);
  r.gui->destroy();
  CHECK(r.closedCalls == 0);
}

// Display scaling above 100 %: the Windows window is in physical pixels, and the page's narrowest layout is 800 x 480 CSS pixels.
static void testTheMinimumAndTheDefaultAreInPhysicalPixelsAtAScaleAbove100Percent() {
  std::filesystem::remove_all(kDataHome);
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.script.scale = 1.5;
  CHECK(r.gui->create("fake-api", false));
  CHECK(r.gui->width() == 1440 && r.gui->height() == 900);  // 960 x 600 at 150 %
  uint32_t w = 100, h = 100;
  r.gui->adjustSize(&w, &h);
  CHECK(w == 1200 && h == 720);  // 800 x 480 at 150 %
  w = 1500, h = 800;
  r.gui->adjustSize(&w, &h);
  CHECK(w == 1500 && h == 800);
  r.script.scale = 1.25;  // 800 x 1.25 and 480 x 1.25 are whole
  auto again = std::make_unique<Rig>();
  again->script.scale = 1.25;
  again->gui->create("fake-api", false);
  uint32_t w2 = 1, h2 = 1;
  again->gui->adjustSize(&w2, &h2);
  CHECK(w2 == 1000 && h2 == 600);
  auto odd = std::make_unique<Rig>();
  odd->script.scale = 1.1;
  odd->gui->create("fake-api", false);  // never a pixel short of the minimum
  uint32_t w3 = 1, h3 = 1;
  odd->gui->adjustSize(&w3, &h3);
  CHECK(w3 == 880 && h3 == 528);
}

static void testTheSizeIsRememberedAsTheSameWindowWhateverTheScale() {
  std::filesystem::remove_all(kDataHome);
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.script.scale = 1.5;
    r.open();
    CHECK(r.gui->setSize(1500, 900));  // 1000 x 600 CSS pixels
    r.gui->destroy();
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.script.scale = 1.5;
    CHECK(r.gui->create("fake-api", false));
    CHECK(r.gui->width() == 1500 && r.gui->height() == 900);  // reopens as it was
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;  // the same machine at 100 % (another monitor, another day)
    CHECK(r.gui->create("fake-api", false));
    CHECK(r.gui->width() == 1000 && r.gui->height() == 600);
  }
}

static void testAWindowMovedToAnotherScaleIsAskedForTheSameLayoutAndKeepsTheMinimum() {
  std::filesystem::remove_all(kDataHome);
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  r.open();  // 960 x 600 at 100 %
  r.script.scaleChange = 2.0;
  r.gui->onTimer(5);
  CHECK(r.host.resizeRequests.size() == 1);
  CHECK(r.host.resizeRequests[0].width == 1920 && r.host.resizeRequests[0].height == 1200);
  uint32_t w = 100, h = 100;
  r.gui->adjustSize(&w, &h);
  CHECK(w == 1600 && h == 960);
  r.script.scaleChange = 2.0;  // said again: nothing new
  r.gui->onTimer(5);
  CHECK(r.host.resizeRequests.size() == 1);
}

static void testAResizeTheHostRefusesAfterAScaleChangeKeepsTheSizeTheWindowReallyHasAndTheRememberedOne() {
  std::filesystem::remove_all(kDataHome);
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.host.acceptsResize = false;
    r.open();
    CHECK(r.gui->setSize(1200, 800));  // 1200 x 800 CSS pixels, chosen by the player
    r.script.scaleChange = 2.0;
    r.gui->onTimer(5);
    CHECK(r.host.resizeRequests.size() == 1);
    CHECK(r.gui->width() == 1200 && r.gui->height() == 800);  // the window did not change: get_size says so
    uint32_t w = 1, h = 1;
    r.gui->adjustSize(&w, &h);
    CHECK(w == 1600 && h == 960);  // but the minimum is that of the new scale
    r.gui->destroy();
  }
  auto rp = std::make_unique<Rig>();
  Rig& r = *rp;
  CHECK(r.gui->create("fake-api", false));
  CHECK(r.gui->width() == 1200 && r.gui->height() == 800);  // what the player chose, not what the refused scale made of it
}

static void testWithoutTheWebView2RuntimeTheWindowSaysWhatToInstall() {
  const std::string text = webview2Message(WebView2Problem::NotInstalled, "");
  CHECK(text.find("Otomancer is playing") != std::string::npos);  // the Plugin works either way
  CHECK(text.find("WebView2 Runtime") != std::string::npos && text.find("not installed") != std::string::npos);
  CHECK(text.find(webview2DownloadUrl()) != std::string::npos);
  CHECK(std::string(webview2DownloadUrl()).rfind("https://", 0) == 0);
  CHECK(text.find("close and reopen") != std::string::npos);
}

static void testARuntimeThatCannotStartIsNotSaidToBeMissing() {
  const std::string text = webview2Message(WebView2Problem::DidNotStart, "126.0.2592.87");
  CHECK(text.find("Otomancer is playing") != std::string::npos);
  CHECK(text.find("126.0.2592.87") != std::string::npos);  // what is installed
  CHECK(text.find("not installed") == std::string::npos);
  CHECK(text.find("did not start") != std::string::npos);
  CHECK(text.find(webview2DownloadUrl()) != std::string::npos);  // repairing it is the way on
  const std::string unknown = webview2Message(WebView2Problem::DidNotStart, "");  // a runtime named by the player's environment: no version
  CHECK(unknown.find("did not start") != std::string::npos && unknown.find("version") == std::string::npos);
}

static std::string logText(const std::filesystem::path& file) {
  std::ifstream in(file, std::ios::binary);
  return std::string(std::istreambuf_iterator<char>(in), {});
}
static size_t countOf(const std::string& text, const std::string& part) {
  size_t n = 0;
  for (size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + part.size())) ++n;
  return n;
}

// The diagnostic log (ui.log): each step between the host's click and the window, the early returns included, the first tick once, and never
// what the page said.
static void testTheLogFollowsEachStepAndNeverWhatThePageSaid() {
  const std::filesystem::path file = kDataHome / "log-test" / "ui.log";
  uiLogUseFile(file);
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.open();
    r.script.pageSays = {R"({"t":"keys","secret":"sk-SECRET-PROMPT-TEXT"})"};
    for (int i = 0; i < 5; ++i) r.gui->onTimer(5);
    r.gui->show();
    r.gui->destroy();
  }
  {
    auto rp = std::make_unique<Rig>();
    Rig& r = *rp;
    r.host.offersTimer = false;
    CHECK(!r.gui->create("fake-api", false));
    const clap_window window{"fake-api", {}};
    CHECK(!r.gui->setParent(&window));  // the host never got a window out of create
    CHECK(!r.gui->show());
    CHECK(!r.gui->create("x11", true));
  }
  const std::string text = logText(file);
  CHECK(countOf(text, "timer: first tick") == 1);  // five ticks, one line
  CHECK(countOf(text, "page: first message received") == 1);
  CHECK(text.find("SECRET") == std::string::npos && text.find("keys") == std::string::npos);
  CHECK(text.find("host timer register_timer period=16ms -> 1 id=5") != std::string::npos);
  CHECK(text.find("host get_extension id=clap.timer-support offered=no") != std::string::npos);
  CHECK(text.find("gui create: scale=1.00 size=960x600") != std::string::npos);
  CHECK(text.find("refused: the host offers no timer support") != std::string::npos);
  CHECK(text.find("gui set_parent refused: create did not run") != std::string::npos);
  CHECK(text.find("gui show: no window is open") != std::string::npos);
  CHECK(text.find("gui create refused: api x11 floating=1") != std::string::npos);
  uiLogUseFile(std::filesystem::path());
}

static void testTheLogSaysWhichTimerDrivesTheWindow() {
  const std::filesystem::path file = kDataHome / "log-own-timer" / "ui.log";
  uiLogUseFile(file);
  {
    auto rp = std::make_unique<Rig>(true, true);
    Rig& r = *rp;
    r.host.offersTimer = false;
    r.open();
    r.script.pageSays = {R"({"t":"hello"})"};
    r.ownTimer.fire();
    r.ownTimer.fire();
    r.gui->destroy();
  }
  const std::string text = logText(file);
  CHECK(text.find("timer: the host offers none, the Plugin's own timer drives the window period=16ms") != std::string::npos);
  CHECK(text.find("timer: first tick source=own") != std::string::npos);
  CHECK(countOf(text, "timer: first tick") == 1);
  CHECK(text.find("timer: own timer stopped") != std::string::npos);
  CHECK(text.find("page: first line sent to the page") != std::string::npos);  // the answer to the page's hello went out on the own timer's tick
  CHECK(text.find("window closed (page messages=1, lines sent to the page=") != std::string::npos);
  CHECK(text.find("refused: the host offers no timer support") == std::string::npos);
  uiLogUseFile(std::filesystem::path());
}

int main() {
  useOwnDataFolder();
  testTheLogFollowsEachStepAndNeverWhatThePageSaid();
  testOnlyTheBackendsApiIsSupportedAndNeverFloating();
  testWithoutTimerSupportThereIsNoWindow();
  testAHostWithNoTimerSupportStillGetsAWindowDrivenByTheOwnTimer();
  testAHostWithNoTimerSupportAndNoOwnTimerStillHasNoWindow();
  testTheHostsTimerIsUsedWhenTheHostOffersOne();
  testAHostTimerThatCannotBeRegisteredFallsBackToTheOwnTimer();
  testAnOwnTimerThatCannotStartFailsSetParentAndLeavesNoWindow();
  testATickWhileATickIsRunningIsNotRunInsideIt();
  testTheWindowDestroyedInsideATickIsNotUsedAgainByThatTick();
  testTheWholeControllerDestroyedInsideATickIsNotTouchedAfterIt();
  testTheHostsTimerIsUnregisteredWhenTheControllerIsDestroyedInsideATick();
  testAWindowReplacedInsideATickIsNotClosedByTheOldTick();
  testSeveralInstancesEachHaveATimerOfTheirOwn();
  testTheWindowThatWentAwayStopsTheOwnTimerAndAReopenedOneStartsItAgain();
  testTheLogSaysWhichTimerDrivesTheWindow();
  testTheWindowOpensAtTheDefaultSizeAndTheTimerRuns();
  testAHelloFromThePageIsAnsweredWithTheStateOnTheNextTick();
  testATickOfAnotherTimerDoesNothing();
  testAWindowThatWentAwayIsLeftAloneUntilTheHostParentsAgain();
  testAParentThatCannotBeUsedFailsAndNeedsNoWindow();
  testTheInstanceIsToldTheWindowIsGoneBeforeTheBackendIsClosed();
  testANewParentClosesTheWindowItReplaces();
  testAWindowTheBackendReportsGoneIsReportedToTheInstanceOnce();
  testAWindowTheBackendCannotReachIsLeftAloneUntilTheEnd();
  testWithNoBackendEveryEntryPointIsSafeAndSaysNo();
  testTheWindowHasAMinimumSize();
  testTheWindowReopensAtTheLastSizeOnThisMachine();
  testASizeTheHostChangedWithoutAskingIsKeptEvenIfReportedJustBeforeTheEnd();
  testTheMinimumAndTheDefaultAreInPhysicalPixelsAtAScaleAbove100Percent();
  testTheSizeIsRememberedAsTheSameWindowWhateverTheScale();
  testAWindowMovedToAnotherScaleIsAskedForTheSameLayoutAndKeepsTheMinimum();
  testAResizeTheHostRefusesAfterAScaleChangeKeepsTheSizeTheWindowReallyHasAndTheRememberedOne();
  testWithoutTheWebView2RuntimeTheWindowSaysWhatToInstall();
  testARuntimeThatCannotStartIsNotSaidToBeMissing();
  std::filesystem::remove_all(kDataHome);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("window controller tests passed");
  return 0;
}
