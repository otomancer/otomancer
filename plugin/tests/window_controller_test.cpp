// The part of the Plugin's window that every platform shares (docs/plugin-window.md, Platforms): the controller that sits between the
// CLAP gui and timer extensions, the UI bridge and a platform's WindowBackend. The backend here is a fake, so this runs on the three OSs
// with no window, no helper process and no webview.
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#include "check.h"
#include "gui_controller.h"
#include "instrument.h"
#include "library_folder.h"
#include "ui_bridge.h"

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
};

class FakeBackend : public WindowBackend {
 public:
  explicit FakeBackend(Script& script) : s_(script) {}
  const char* api() const override { return "fake-api"; }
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
    for (const std::string& line : s_.pageSays) events.fromPage(line);
    s_.pageSays.clear();
    if (s_.hostResized) events.resized(s_.hostSize);
    s_.hostResized = false;
    return s_.status;
  }

 private:
  Script& s_;
};

// A host with timer support, and what it was asked.
struct FakeHost {
  clap_host host{};
  clap_host_timer_support timer{};
  bool offersTimer = true;
  int registered = 0, unregistered = 0;
  clap_id id = 5;
  FakeHost() {
    host.host_data = this;
    host.get_extension = [](const clap_host* h, const char* ext) -> const void* {
      auto* self = static_cast<FakeHost*>(h->host_data);
      return self->offersTimer && std::string(ext) == CLAP_EXT_TIMER_SUPPORT ? &self->timer : nullptr;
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
  FakeHost host;
  Instrument instrument;
  int closedCalls = 0;  // UiBridge::closed asks the host to flush: that is how the test sees the instance told
  UiBridge bridge{instrument, [this] {
                    UiBridge::Hooks hooks;
                    hooks.requestFlush = [this] { ++closedCalls; };
                    return hooks;
                  }()};
  std::unique_ptr<GuiController> gui;
  explicit Rig(bool withBackend = true) {
    script.closedCalls = &closedCalls;
    gui = std::make_unique<GuiController>(&host.host, &bridge, withBackend ? std::make_unique<FakeBackend>(script) : nullptr);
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

int main() {
  useOwnDataFolder();
  testOnlyTheBackendsApiIsSupportedAndNeverFloating();
  testWithoutTimerSupportThereIsNoWindow();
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
  std::filesystem::remove_all(kDataHome);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("window controller tests passed");
  return 0;
}
