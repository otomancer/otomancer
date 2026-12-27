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
#include <fstream>
#include <iterator>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "check.h"
#include "instrument.h"
#include "library_folder.h"
#include "test_host.h"
#include "ui_bridge.h"
#include "ui_log.h"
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

std::wstring textOf(HWND window) {
  wchar_t text[2048] = {};
  GetWindowTextW(window, text, 2048);
  return text;
}

bool contains(const std::wstring& text, const wchar_t* part) { return text.find(part) != std::wstring::npos; }

// Where the keyboard is, whichever process's window it is in.
HWND focusedWindow() {
  GUITHREADINFO info{sizeof info};
  return GetGUIThreadInfo(0, &info) ? info.hwndFocus : nullptr;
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
  std::vector<std::string> sent;  // what went to the page
  std::vector<WindowSize> sizes;
  std::vector<double> scales;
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
  void scaled(double scale) override { scales.push_back(scale); }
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
    for (const std::string& line : bridge.poll()) {
      sent.push_back(line);
      backend->toPage(line);
    }
    backend->flush();
  }
  bool told(const char* text) const {
    for (const std::string& line : sent)
      if (line.find(text) != std::string::npos) return true;
    return false;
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

// The Library is the folder every instance and host shares (ADR 0004): a change another one makes while this window is open is told to
// the page (`libraryChanged`, the page then asks for the Library again), where Linux has had inotify and Windows a change notification.
static void testALibraryChangeAnotherInstanceMakesIsToldToTheOpenPage() {
  auto s = makeSession();
  CHECK(s->open(960, 600));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  runUntil({s.get()}, [] { return false; }, 500);
  CHECK(!s->told("libraryChanged"));
  LibraryFolder other(LibraryFolder::defaultRoot());  // another instance, or another Plugin host
  CHECK(other.put("entries", "from-the-other", "{\"id\":\"from-the-other\",\"label\":{\"name\":\"Elsewhere\"}}"));
  CHECK(runUntil({s.get()}, [&] { return s->told("libraryChanged"); }, 10000));
}

// A window closed in the middle of a Generation: the page that held it is gone, and the instance, which kept the note of it, tells the next
// page that the turn was interrupted (once).
static void testAWindowClosedDuringAGenerationShowsTheTurnAsInterruptedWhenItOpensAgain() {
  auto s = makeSession();
  CHECK(s->open(960, 600));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  s->bridge.fromUi("{\"t\":\"running\",\"data\":\"{\\\"prompt\\\":\\\"glassy rain\\\"}\"}");  // what the page says when a Generation starts
  s->backend->detach();
  s->bridge.closed();  // what the controller tells the instance
  s->sent.clear();
  s->lines.clear();
  clap_window window{};
  window.api = CLAP_WINDOW_API_WIN32;
  window.win32 = s->parent;
  CHECK(s->backend->attach(&window, {960, 600}));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  CHECK(s->told("\"interrupted\"") && s->told("glassy rain"));
  // told once: a third window does not show it again
  s->backend->detach();
  s->bridge.closed();
  s->sent.clear();
  s->lines.clear();
  CHECK(s->backend->attach(&window, {960, 600}));
  CHECK(runUntil({s.get()}, [&] { return pageIsUp(*s); }, kLoadMs));
  CHECK(!s->told("\"interrupted\""));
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

static void testWithoutARuntimeTheWindowSaysWhatToInstallAndNothingElseIsCreated() {
  auto s = std::make_unique<Session>(makeWebView2Window([] { return false; }));
  CHECK(s->open(960, 600));  // the Plugin's window opens: its host is not told it failed
  HWND message = GetWindow(s->parent, GW_CHILD);
  CHECK(message != nullptr);
  CHECK(clientSize(message).cx == 960 && clientSize(message).cy == 600);
  const std::wstring text = textOf(message);
  CHECK(contains(text, L"Otomancer is playing") && contains(text, L"WebView2 Runtime") && contains(text, L"not installed"));
  CHECK(contains(text, L"https://developer.microsoft.com/microsoft-edge/webview2"));
  CHECK(!fs::exists(kDataHome / "Otomancer" / "WebView2"));  // no webview was made
  // it is a window like the page's: it follows the host's, is shown and hidden, and goes with the close
  SetWindowPos(s->parent, nullptr, 0, 0, 1100, 700, SWP_NOZORDER | SWP_NOMOVE | SWP_NOACTIVATE);
  CHECK(runUntil({s.get()}, [&] { return !s->sizes.empty(); }, 5000));
  CHECK(s->status == WindowStatus::Open);
  CHECK(clientSize(message).cx == 1100 && clientSize(message).cy == 700);
  CHECK(s->backend->hide() && !IsWindowVisible(message));
  CHECK(s->backend->show() && IsWindowVisible(message));
  s->backend->toPage("{\"type\":\"state\"}");  // nobody to take it: harmless
  s->backend->flush();
  CHECK(s->backend->pump(*s) == WindowStatus::Open);
  s->backend->detach();
  CHECK(GetWindow(s->parent, GW_CHILD) == nullptr);
  CHECK(s->lines.empty());
  // and it can be opened again, the runtime having been installed meanwhile or not
  clap_window window{};
  window.api = CLAP_WINDOW_API_WIN32;
  window.win32 = s->parent;
  CHECK(s->backend->attach(&window, {960, 600}));
  CHECK(GetWindow(s->parent, GW_CHILD) != nullptr);
}

// A runtime that cannot start: the page never comes, and neither the Plugin nor the host may crash or wait for it.
static void testARuntimeThatCannotStartShowsAMessageAndNeverBlocksOrCrashesTheHost() {
  const fs::path empty = kDataHome / "empty-runtime";
  fs::create_directories(empty);
  SetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", empty.wstring().c_str());
  {
    auto s = makeSession(1500);  // a page not up after a second and a half is not coming
    const long long start = nowMs();
    CHECK(s->open(960, 600));
    CHECK(nowMs() - start < 5000);
    // before the deadline it is a blank; after it, the window says it did not start
    CHECK(runUntil({s.get()}, [&] { HWND w = GetWindow(s->parent, GW_CHILD); return w && contains(textOf(w), L"did not start"); }, 6000));
    HWND message = GetWindow(s->parent, GW_CHILD);
    CHECK(contains(textOf(message), L"Otomancer is playing") && contains(textOf(message), L"https://developer.microsoft.com/microsoft-edge/webview2"));
    CHECK(!contains(textOf(message), L"not installed"));
    CHECK(clientSize(message).cx == 960 && clientSize(message).cy == 600);
    CHECK(s->status == WindowStatus::Open);
    CHECK(s->lines.empty());
    for (int i = 0; i < 2000; ++i) s->backend->toPage(std::string(2000, 'x'));  // nobody takes them: they are not kept for ever
    s->backend->flush();
    CHECK(s->backend->pump(*s) == WindowStatus::Open);
    const long long detach = nowMs();
    s->backend->detach();
    CHECK(nowMs() - detach < 5000);
    CHECK(GetWindow(s->parent, GW_CHILD) == nullptr);
  }
  SetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", nullptr);
}

// Display scaling: what the system says it is, told to the controller at the first tick (this test's process is not DPI aware: 1).
static void testTheDisplayScaleIsReportedAndIsTheWindowsOwn() {
  auto s = makeSession();
  CHECK(s->backend->scale() >= 1.0);  // before there is a window: the system's
  CHECK(s->open(960, 600));
  s->tick();
  CHECK(s->scales.size() == 1);
  typedef UINT(WINAPI * GetDpiForWindowFn)(HWND);
  auto dpi = reinterpret_cast<GetDpiForWindowFn>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetDpiForWindow"));
  if (dpi) {
    CHECK(s->scales.back() == dpi(s->parent) / 96.0);
    CHECK(s->backend->scale() == s->scales.back());
  }
  s->tick();
  CHECK(s->scales.size() == 1);  // said when it changes
}

// The tests of the keyboard need a session that lets this process have the foreground and, for the click, move the mouse. A session that does
// not (a locked desktop, a runner without an interactive one) is nothing the Plugin can be blamed for: the test then says so and does not
// run. When it does run, what it finds is the Plugin's.
struct Foreground {
  HWND window;
  bool ok = false;
  explicit Foreground(HWND w) : window(w) {
    SetWindowPos(window, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE);  // nothing of the session's covers it
    SetForegroundWindow(window);
    ok = GetForegroundWindow() == window;
  }
  ~Foreground() { SetWindowPos(window, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE); }
};

void notChecked(const char* why) { std::printf("not checked: %s (checked by hand)\n", why); }

// Opens a session and waits until its page is up and has stopped asking: the page that says hello is the first document, loaded again once
// the bindings exist, and it is the second that takes a click.
bool openAndSettle(Session& s) {
  if (!s.open(960, 600) || !runUntil({&s}, [&] { return pageIsUp(s); }, kLoadMs)) return false;
  size_t seen = 0;
  long long quietSince = nowMs();
  return runUntil({&s}, [&] {
    if (s.lines.size() != seen) seen = s.lines.size(), quietSince = nowMs();
    return nowMs() - quietSince > 3000;  // nothing more asked of the instance for three seconds
  }, 60000);
}

bool inside(HWND view, HWND window) { return window && (window == view || IsChild(view, window)); }

// The space bar: a click in the page leaves the webview's window with the keyboard, and the page then says it wants none (the page's side is
// web/test/plugin-keyboard.test.ts); the backend must hand the focus to the host's window, whose message loop is where a DAW sees the keys.
static void testAClickInThePageGivesTheKeyboardBackToTheHostWindow() {
  auto s = makeSession();
  CHECK(openAndSettle(*s));
  HWND view = GetWindow(s->parent, GW_CHILD);
  Foreground foreground(s->parent);
  if (!foreground.ok) return notChecked("this session does not let the test have the foreground");
  SetFocus(view);
  RECT where{};
  GetWindowRect(view, &where);
  const POINT at{(where.left + where.right) / 2, (where.top + where.bottom) / 2};  // the middle of the page, wherever the window is
  POINT now{};
  const HWND under = WindowFromPoint(at);
  if (!inside(view, under)) return notChecked("the middle of the window is not on the screen or is covered");
  if (!SetCursorPos(at.x, at.y) || !GetCursorPos(&now) || now.x != at.x || now.y != at.y) return notChecked("this session does not let the test move the mouse");
  INPUT click[2] = {};
  click[0].type = click[1].type = INPUT_MOUSE;
  click[0].mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
  click[1].mi.dwFlags = MOUSEEVENTF_LEFTUP;
  if (SendInput(2, click, sizeof(INPUT)) != 2) return notChecked("this session does not let the test click");
  // From here on the click was made, in the page, and the keyboard has to come back to the host.
  CHECK(runUntil({s.get()}, [&] { return focusedWindow() == s->parent; }, 10000));
}

// A host that gives its child window the focus whenever it gets it must not end up with the focus inside the webview: the focus of choc's
// window is kept from WebView2 while no text field wants the keyboard.
static void testTheFocusGivenToTheWebViewsWindowIsNotPassedOnToWebView2UnlessATextFieldWantsIt() {
  auto s = makeSession();
  CHECK(openAndSettle(*s));
  HWND view = GetWindow(s->parent, GW_CHILD);
  Foreground foreground(s->parent);
  if (!foreground.ok) return notChecked("this session does not let the test have the foreground");
  SetFocus(view);
  runUntil({s.get()}, [] { return false; }, 1000);  // WebView2 would take it asynchronously
  const HWND focus = focusedWindow();
  CHECK(!IsChild(view, focus));  // WebView2's own window took it: the Plugin passed it on
  if (focus != view) return notChecked("this session does not let the test set the focus");
}

// The diagnostic log (ui.log, in the test's own per-user folder): the steps of a window that comes up, with no page content in it.
static void testTheLogFollowsTheWindowFromCreationToDetach() {
  const fs::path file = kDataHome / "Otomancer" / "Logs" / "ui.log";
  CHECK(uiLogFile() == file);  // the default on Windows: %APPDATA%\Otomancer\Logs\ui.log
  std::error_code ignored;
  fs::remove(file, ignored);
  {
    auto s = makeSession();
    CHECK(openAndSettle(*s));
    CHECK(!s->lines.empty());
    s->backend->detach();
  }
  std::ifstream in(file, std::ios::binary);
  const std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  for (const char* step : {"webview2 attach:", "webview2 runtime check: installed=1", "webview2 user data folder:", "webview2 loadedOK=1", "webview2 webviewIsReady:",
                           "webview2 attached", "webview2 first pump:", "webview2 first message from the page:", "webview2 detach:", "hwnd=", "valid=1 visible=", "client="})
    CHECK(text.find(step) != std::string::npos);
  CHECK(text.find("\"t\":") == std::string::npos && text.find("hello") == std::string::npos);  // the page's lines are never in it
}

// --- a host with no `clap.timer-support`, as Bitwig 6.1.10 on Windows: the Plugin's own timer must drive the window ---

std::string uiLogText() {
  std::ifstream in(kDataHome / "Otomancer" / "Logs" / "ui.log", std::ios::binary);
  return std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
}

size_t countOf(const std::string& text, const std::string& part) {
  size_t n = 0;
  for (size_t at = text.find(part); at != std::string::npos; at = text.find(part, at + part.size())) ++n;
  return n;
}

// The message-only windows of the Plugin's own timers that exist now.
int ownTimerWindows() {
  int n = 0;
  for (HWND w = FindWindowExW(HWND_MESSAGE, nullptr, L"OtomancerTimer", nullptr); w; w = FindWindowExW(HWND_MESSAGE, w, L"OtomancerTimer", nullptr)) ++n;
  return n;
}

// One instance as a host with no timer support drives it: only the CLAP gui calls and the thread's message loop. The test never fires a tick
// itself, so a page that talks is a page that the Plugin's own timer carried.
struct TimerlessInstance {
  testhost::Host host;
  HWND parent = nullptr;
  bool open = false;
  TimerlessInstance() { host.offerTimerSupport(false); }
  bool openWindow() {
    const clap_plugin* p = host.plugin();
    const clap_plugin_gui* gui = host.guiExt();
    if (!gui || !gui->create(p, CLAP_WINDOW_API_WIN32, false)) return false;
    parent = makeParent(960, 600);
    clap_window window{};
    window.api = CLAP_WINDOW_API_WIN32;
    window.win32 = parent;
    open = gui->set_parent(p, &window);
    if (open) gui->show(p);
    return open;
  }
  void closeWindow() {
    if (open) host.guiExt()->destroy(host.plugin());
    open = false;
    if (parent) DestroyWindow(parent);
    parent = nullptr;
  }
  ~TimerlessInstance() { closeWindow(); }
};

static void testAHostWithNoTimerSupportStillGetsAWindowThatTalksToTheInstance() {
  fs::remove(kDataHome / "Otomancer" / "Logs" / "ui.log");
  {
    TimerlessInstance a;
    CHECK(ownTimerWindows() == 0);
    CHECK(a.openWindow());  // before the fix: gui.create -> 0, "the host offers no timer support"
    CHECK(!a.host.timerRegistered());  // the host has none, and was asked for none
    CHECK(ownTimerWindows() == 1);
    // The page says hello, the instance answers on a tick, the page goes on to ask for its settings, keys and Library: all carried by the
    // Plugin's own timer on this thread's message loop.
    CHECK(runUntil({}, [] { return uiLogText().find("page: first line sent to the page") != std::string::npos; }, kLoadMs));
    runUntil({}, [] { return false; }, 3000);
    a.closeWindow();
    CHECK(ownTimerWindows() == 0);  // killed with the window: nothing left to fire into a destroyed instance
  }
  const std::string text = uiLogText();
  CHECK(text.find("host get_extension id=clap.timer-support offered=no") != std::string::npos);
  CHECK(text.find("timer: the host offers none, the Plugin's own timer drives the window period=16ms") != std::string::npos);
  CHECK(text.find("timer: first tick source=own") != std::string::npos);
  CHECK(text.find("own timer: started") != std::string::npos && text.find("own timer: stopped") != std::string::npos);
  CHECK(text.find("refused") == std::string::npos);
  unsigned long messages = 0;
  const size_t at = text.find("window closed (page messages=");
  CHECK(at != std::string::npos);
  if (at != std::string::npos) std::sscanf(text.c_str() + at, "window closed (page messages=%lu", &messages);
  CHECK(messages >= 4);  // hello, settings, keys and library: the page got the instance's answer and went on
}

static void testSeveralInstancesWithNoTimerSupportEachHaveTheirOwnTimerAndOneClosingLeavesTheOthers() {
  fs::remove(kDataHome / "Otomancer" / "Logs" / "ui.log");
  TimerlessInstance a, b;
  CHECK(a.openWindow() && b.openWindow());
  CHECK(ownTimerWindows() == 2);
  CHECK(runUntil({}, [] { return countOf(uiLogText(), "page: first line sent to the page") == 2; }, kLoadMs));
  a.closeWindow();
  CHECK(ownTimerWindows() == 1);
  runUntil({}, [] { return false; }, 1500);  // the message loop goes on for the one that is left
  CHECK(b.open && ownTimerWindows() == 1);
  b.closeWindow();
  CHECK(ownTimerWindows() == 0);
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
  testWithoutARuntimeTheWindowSaysWhatToInstallAndNothingElseIsCreated();
  testThePageStartsAsksTheInstanceForItsStateAndGetsTheAnswers();
  testTheWebViewFollowsTheSizeTheHostSetsAndTheSizeTheHostChangedByItself();
  testClosingAndReopeningTheWindowStartsTheSamePageAgain();
  testTheLogFollowsTheWindowFromCreationToDetach();
  testALibraryChangeAnotherInstanceMakesIsToldToTheOpenPage();
  testAWindowClosedDuringAGenerationShowsTheTurnAsInterruptedWhenItOpensAgain();
  testTwoInstancesHaveWindowsOfTheirOwn();
  testTheDisplayScaleIsReportedAndIsTheWindowsOwn();
  testAClickInThePageGivesTheKeyboardBackToTheHostWindow();
  testTheFocusGivenToTheWebViewsWindowIsNotPassedOnToWebView2UnlessATextFieldWantsIt();
  testARuntimeThatCannotStartShowsAMessageAndNeverBlocksOrCrashesTheHost();
  testAHostWithNoTimerSupportStillGetsAWindowThatTalksToTheInstance();
  testSeveralInstancesWithNoTimerSupportEachHaveTheirOwnTimerAndOneClosingLeavesTheOthers();
  std::error_code ignored;
  fs::remove_all(kDataHome, ignored);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("webview2 window tests passed");
  return 0;
}
