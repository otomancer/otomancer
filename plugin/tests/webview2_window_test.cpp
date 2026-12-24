// Windows' WindowBackend (webview2_window.cpp) for real: a WebView2 webview in this process, under a window of the test's own, with a
// real UiBridge answering the page. No DAW, no keyboard or mouse: the page's lines are what is watched. Skipped (77) where no WebView2 runtime
// is installed, unless OTOMANCER_REQUIRE_WEBVIEW2 is set (CI): then a missing runtime is a failure, so the test cannot pass by not running.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "check.h"
#include "instrument.h"
#include "ui_bridge.h"
#include "webview2_window.h"

using namespace otomancer;
namespace fs = std::filesystem;

namespace {

const fs::path kDataHome = fs::temp_directory_path() / ("otomancer_webview2_window_test_" + std::to_string(GetCurrentProcessId()));
constexpr int kLoadMs = 90000;  // the first WebView2 of a machine can take a while to start

long long nowMs() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

HWND makeParent(int w, int h) {
  HWND window = CreateWindowExW(0, L"STATIC", L"", WS_POPUP | WS_CLIPCHILDREN, 0, 0, w, h, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
  ShowWindow(window, SW_SHOWNA);
  return window;
}

SIZE clientSize(HWND window) {
  RECT r{};
  GetClientRect(window, &r);
  return {r.right - r.left, r.bottom - r.top};
}

// One window as the Plugin host's controller drives it: the backend, a bridge to an instance, and what the page said.
struct Session : WindowEvents {
  Instrument instrument;  // large: a Session lives on the heap
  UiBridge bridge{instrument, [] {
                    UiBridge::Hooks hooks;
                    hooks.requestFlush = [] {};
                    hooks.macroNames = [](const std::string (&)[4]) {};
                    hooks.markDirty = [] {};
                    return hooks;
                  }()};
  std::unique_ptr<WindowBackend> backend;
  HWND parent = nullptr;
  std::vector<std::string> lines;
  std::vector<WindowSize> sizes;
  WindowStatus status = WindowStatus::Open;

  explicit Session(std::unique_ptr<WindowBackend> b) : backend(std::move(b)) {}
  ~Session() {
    if (backend) backend->detach();
    if (parent) DestroyWindow(parent);
  }
  void fromPage(std::string_view line) override {
    lines.emplace_back(line);
    bridge.fromUi(line);
  }
  void resized(WindowSize size) override { sizes.push_back(size); }
  bool open(int w, int h) {
    parent = makeParent(w, h);
    clap_window window{};
    window.api = CLAP_WINDOW_API_WIN32;
    window.win32 = parent;
    return backend->attach(&window, {static_cast<uint32_t>(w), static_cast<uint32_t>(h)});
  }
  // What the controller does on a tick.
  void tick() {
    status = backend->pump(*this);
    if (status != WindowStatus::Open) return;
    for (const std::string& line : bridge.poll()) backend->toPage(line);
    backend->flush();
  }
  bool said(const char* text) const {
    for (const std::string& line : lines)
      if (line.find(text) != std::string::npos) return true;
    return false;
  }
};

// The message loop of the thread, and a tick for each session, until `done` or the time is up.
bool runUntil(std::vector<Session*> sessions, const std::function<bool()>& done, int ms) {
  const long long end = nowMs() + ms;
  while (nowMs() < end) {
    MSG msg;
    while (PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
    for (Session* s : sessions) s->tick();
    if (done()) return true;
    MsgWaitForMultipleObjects(0, nullptr, FALSE, 10, QS_ALLINPUT);
  }
  return done();
}

std::unique_ptr<Session> makeSession(unsigned notReadyAfterMs = 30000) { return std::make_unique<Session>(makeWebView2Window(webview2RuntimeInstalled, notReadyAfterMs)); }

bool pageIsUp(const Session& s) { return s.said("\"hello\"") && s.said("\"settings\"") && s.said("\"keys\"") && s.said("\"library\""); }

}  // namespace

static void testThePageStartsAsksTheInstanceForItsStateAndGetsTheAnswers() {
  auto s = makeSession();
  CHECK(std::string(s->backend->api()) == CLAP_WINDOW_API_WIN32);
  CHECK(s->open(960, 600));
  // hello -> state -> the settings, the keys and the Library are asked for one after the other: each answer reached the page and the
  // page's next question reached the instance
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  CHECK(s->status == WindowStatus::Open);
  // the webview's data is in the Plugin's own folder, and the host's environment is left as it was
  CHECK(fs::exists(kDataHome / "Otomancer" / "WebView2" / "EBWebView"));
  wchar_t buffer[8];
  CHECK(GetEnvironmentVariableW(L"WEBVIEW2_USER_DATA_FOLDER", buffer, 8) == 0);
}

static void testTheWebViewFollowsTheSizeTheHostSetsAndTheSizeTheHostChangedByItself() {
  auto s = makeSession();
  CHECK(s->open(960, 600));
  HWND view = GetWindow(s->parent, GW_CHILD);
  CHECK(view != nullptr);
  CHECK(clientSize(view).cx == 960 && clientSize(view).cy == 600);
  CHECK(s->backend->setSize({1000, 700}));
  CHECK(clientSize(view).cx == 1000 && clientSize(view).cy == 700);
  // a host (Bitwig) that resizes its window without calling set_size
  SetWindowPos(s->parent, nullptr, 0, 0, 900, 650, SWP_NOZORDER | SWP_NOMOVE | SWP_NOACTIVATE);
  CHECK(runUntil({s.get()}, [&] { return !s->sizes.empty(); }, 5000));
  CHECK(s->sizes.back().width == 900 && s->sizes.back().height == 650);
  CHECK(clientSize(view).cx == 900 && clientSize(view).cy == 650);
}

static void testClosingAndReopeningTheWindowStartsTheSamePageAgain() {
  auto s = makeSession();
  CHECK(s->open(960, 600));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  s->backend->detach();
  CHECK(GetWindow(s->parent, GW_CHILD) == nullptr);  // nothing of the window is left in the host's
  s->lines.clear();
  clap_window window{};
  window.api = CLAP_WINDOW_API_WIN32;
  window.win32 = s->parent;
  CHECK(s->backend->attach(&window, {960, 600}));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
}

static void testTwoInstancesHaveWindowsOfTheirOwn() {
  auto a = makeSession();
  auto b = makeSession();
  CHECK(a->open(960, 600));
  CHECK(b->open(800, 480));
  CHECK(runUntil({a.get(), b.get()}, [&] { return pageIsUp(*a) && pageIsUp(*b); }, kLoadMs));
  a->backend->detach();
  DestroyWindow(a->parent);
  a->parent = nullptr;
  runUntil({b.get()}, [] { return false; }, 1500);
  CHECK(b->status == WindowStatus::Open);  // the other window goes on
  CHECK(GetWindow(b->parent, GW_CHILD) != nullptr);
}

static void testWithoutARuntimeTheWindowIsRefusedAndNothingIsCreated() {
  auto s = std::make_unique<Session>(makeWebView2Window([] { return false; }));
  CHECK(!s->open(960, 600));
  CHECK(GetWindow(s->parent, GW_CHILD) == nullptr);
}

// A runtime that cannot start: the page never comes, and neither the Plugin nor the host may crash or wait for it.
static void testARuntimeThatCannotStartNeverBlocksOrCrashesTheHost() {
  const fs::path empty = kDataHome / "empty-runtime";
  fs::create_directories(empty);
  SetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", empty.wstring().c_str());
  {
    auto s = makeSession(1500);  // a page not up after a second and a half is not coming
    const long long start = nowMs();
    CHECK(s->open(960, 600));
    CHECK(nowMs() - start < 5000);
    CHECK(runUntil({s.get()}, [&] { return s->status == WindowStatus::Unreachable; }, 6000));  // it is judged, not waited for for ever
    CHECK(s->lines.empty());
    for (int i = 0; i < 2000; ++i) s->backend->toPage(std::string(2000, 'x'));  // nobody takes them: they are not kept for ever
    s->backend->flush();
    CHECK(s->backend->pump(*s) == WindowStatus::Unreachable);
    const long long detach = nowMs();
    s->backend->detach();
    CHECK(nowMs() - detach < 5000);
  }
  SetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", nullptr);
}

int main() {
  _putenv_s("APPDATA", kDataHome.string().c_str());  // never the developer's own
  _putenv_s("OTOMANCER_KEYCHAIN", "off");
  fs::create_directories(kDataHome);
  const std::string version = webview2RuntimeVersion();
  std::printf("WebView2 runtime: %s\n", version.empty() ? "none in the registry" : version.c_str());
  if (!webview2RuntimeInstalled()) {
    if (std::getenv("OTOMANCER_REQUIRE_WEBVIEW2")) {
      std::fprintf(stderr, "no WebView2 runtime, and this run requires one\n");
      return 1;
    }
    std::puts("skipped: no WebView2 runtime");
    return 77;
  }
  testWithoutARuntimeTheWindowIsRefusedAndNothingIsCreated();
  testThePageStartsAsksTheInstanceForItsStateAndGetsTheAnswers();
  testTheWebViewFollowsTheSizeTheHostSetsAndTheSizeTheHostChangedByItself();
  testClosingAndReopeningTheWindowStartsTheSamePageAgain();
  testTwoInstancesHaveWindowsOfTheirOwn();
  testARuntimeThatCannotStartNeverBlocksOrCrashesTheHost();
  std::error_code ignored;
  fs::remove_all(kDataHome, ignored);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("webview2 window tests passed");
  return 0;
}
