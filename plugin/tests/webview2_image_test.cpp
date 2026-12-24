// A Reference image in the Plugin's Windows window, in the real WebView2 (docs/plugin-window.md, Images; ticket #37). The Windows backend
// (webview2_window.cpp) hosts the page here with a real UiBridge; the page is driven by webview2_image_driver.mjs, which this test starts with
// node and which speaks to the webview over its DevTools port. What only Windows can do is done here, in answer to the driver's requests:
// answering the native file dialog, and putting an image on the clipboard.
//
// Its own executable, and its own WebView2 data folder: the webview is started with a debugging port, which the other test's browser (same
// process, same folder) could not take. Skipped (77) where there is no WebView2 runtime or no node, unless OTOMANCER_REQUIRE_WEBVIEW2 is set.
// The keys go to Credential Manager under a name of this test's own (OTOMANCER_KEYCHAIN_NAME) and are removed at the end.
// Evidence (evidence.json and screenshots) is written to OTOMANCER_EVIDENCE_DIR, or a temporary folder.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <dbghelp.h>

#include <atomic>
#include <chrono>
#include <thread>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <sstream>
#include <string>
#include <vector>

#include "check.h"
#include "instrument.h"
#include "key_vault.h"
#include "ui_bridge.h"
#include "webview2_window.h"

using namespace otomancer;
namespace fs = std::filesystem;

namespace {

const fs::path kRoot = fs::temp_directory_path() / ("otomancer_webview2_image_test_" + std::to_string(GetCurrentProcessId()));
constexpr int kStandInPort = 19731;
constexpr int kDebugPort = 19732;

std::atomic<const char*> g_stage{"start"};
std::atomic<unsigned long long> g_beat{0};  // one more at every pass of the main thread's loop

// Where another thread of this process is, as module!symbol+offset lines (built while it is suspended, printed after: it may hold stdout's lock).
std::string stackOf(HANDLE thread) {
  std::string out;
#if defined(_M_X64)
  HANDLE self = GetCurrentProcess();
  if (SuspendThread(thread) == static_cast<DWORD>(-1)) return "cannot suspend the thread\n";
  CONTEXT context{};
  context.ContextFlags = CONTEXT_FULL;
  if (GetThreadContext(thread, &context)) {
    SymSetOptions(SYMOPT_UNDNAME | SYMOPT_DEFERRED_LOADS | SYMOPT_LOAD_LINES);
    SymInitialize(self, nullptr, TRUE);
    STACKFRAME64 frame{};
    frame.AddrPC.Offset = context.Rip;
    frame.AddrFrame.Offset = context.Rbp;
    frame.AddrStack.Offset = context.Rsp;
    frame.AddrPC.Mode = frame.AddrFrame.Mode = frame.AddrStack.Mode = AddrModeFlat;
    for (int i = 0; i < 40 && StackWalk64(IMAGE_FILE_MACHINE_AMD64, self, thread, &frame, &context, nullptr, SymFunctionTableAccess64, SymGetModuleBase64, nullptr); ++i) {
      char buffer[sizeof(SYMBOL_INFO) + 256] = {};
      auto* symbol = reinterpret_cast<SYMBOL_INFO*>(buffer);
      symbol->SizeOfStruct = sizeof(SYMBOL_INFO);
      symbol->MaxNameLen = 255;
      DWORD64 displacement = 0;
      const DWORD64 module = SymGetModuleBase64(self, frame.AddrPC.Offset);
      char line[400];
      if (SymFromAddr(self, frame.AddrPC.Offset, &displacement, symbol))
        std::snprintf(line, sizeof line, "  #%d %s+0x%llx (module base 0x%llx)\n", i, symbol->Name, static_cast<unsigned long long>(displacement), static_cast<unsigned long long>(module));
      else std::snprintf(line, sizeof line, "  #%d 0x%llx (module base 0x%llx)\n", i, static_cast<unsigned long long>(frame.AddrPC.Offset), static_cast<unsigned long long>(module));
      out += line;
    }
  }
  ResumeThread(thread);
#endif
  return out;
}
long long nowMs() { return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch()).count(); }

std::string slurp(const fs::path& p) {
  std::ifstream in(p, std::ios::binary);
  std::ostringstream s;
  s << in.rdbuf();
  return s.str();
}
void spit(const fs::path& p, const std::string& text) { std::ofstream(p, std::ios::binary) << text; }

HWND makeParent(int w, int h) {
  HWND window = CreateWindowExW(0, L"STATIC", L"", WS_POPUP | WS_CLIPCHILDREN, 0, 0, w, h, nullptr, nullptr, GetModuleHandleW(nullptr), nullptr);
  ShowWindow(window, SW_SHOWNA);
  return window;
}

struct Session : WindowEvents {
  Instrument instrument;
  UiBridge bridge{instrument, [] {
                    UiBridge::Hooks hooks;
                    hooks.requestFlush = [] {};
                    hooks.macroNames = [](const std::string (&)[4]) {};
                    hooks.markDirty = [] {};
                    return hooks;
                  }()};
  std::unique_ptr<WindowBackend> backend = makeWebView2Window(webview2RuntimeInstalled);
  HWND parent = nullptr;
  WindowStatus status = WindowStatus::Open;

  ~Session() {
    if (backend) backend->detach();
    if (parent) DestroyWindow(parent);
  }
  void fromPage(std::string_view line) override { bridge.fromUi(line); }
  void resized(WindowSize) override {}
  bool open(int w, int h) {
    parent = makeParent(w, h);
    clap_window window{};
    window.api = CLAP_WINDOW_API_WIN32;
    window.win32 = parent;
    return backend->attach(&window, {static_cast<uint32_t>(w), static_cast<uint32_t>(h)});
  }
  void tick() {
    status = backend->pump(*this);
    if (status != WindowStatus::Open) return;
    for (const std::string& line : bridge.poll()) backend->toPage(line);
    backend->flush();
  }
};

// ---- the native file dialog, answered as a player does: the path in the name field, then Open ----
struct DialogSearch {
  HWND dialog = nullptr;
};
std::wstring imageNameOf(DWORD pid) {
  std::wstring name;
  if (HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid)) {
    wchar_t path[MAX_PATH] = {};
    DWORD n = MAX_PATH;
    if (QueryFullProcessImageNameW(process, 0, path, &n)) name = path;
    CloseHandle(process);
  }
  return name;
}
// The webview's file dialog: a dialog window of this process or of the browser's (msedgewebview2.exe), never one of the machine's others.
// (It runs in a modal loop of the thread that opened it, which is the Plugin host's main thread here: so it is answered from another thread.)
BOOL CALLBACK findDialog(HWND w, LPARAM lp) {
  wchar_t cls[64] = {};
  GetClassNameW(w, cls, 64);
  if (wcscmp(cls, L"#32770") != 0 || !IsWindowVisible(w)) return TRUE;
  DWORD pid = 0;
  GetWindowThreadProcessId(w, &pid);
  if (pid != GetCurrentProcessId() && imageNameOf(pid).find(L"msedgewebview2") == std::wstring::npos) return TRUE;
  reinterpret_cast<DialogSearch*>(lp)->dialog = w;
  return FALSE;
}
struct ChildSearch {
  const wchar_t* cls;
  int id;  // 0: any
  HWND found = nullptr;
};
BOOL CALLBACK findChild(HWND w, LPARAM lp) {
  auto* s = reinterpret_cast<ChildSearch*>(lp);
  wchar_t cls[64] = {};
  GetClassNameW(w, cls, 64);
  if (wcscmp(cls, s->cls) == 0 && IsWindowVisible(w) && (s->id == 0 || GetDlgCtrlID(w) == s->id)) {
    s->found = w;
    return FALSE;
  }
  return TRUE;
}

// A state machine run on every tick, so that the page's own work goes on while the dialog is open.
class Dialog {
 public:
  void want(const std::wstring& path) {
    path_ = path;
    startedAt_ = nowMs();
    state_ = State::Looking;
  }
  bool active() const { return state_ != State::Idle; }
  std::string step() {  // the result when there is one, else ""
    if (state_ == State::Idle) return "";
    if (state_ == State::Looking) {
      DialogSearch search;
      EnumWindows(findDialog, reinterpret_cast<LPARAM>(&search));
      if (!search.dialog) return nowMs() - startedAt_ > 30000 ? finish("no-dialog-appeared") : "";
      dialog_ = search.dialog;
      wchar_t title[256] = {};
      DWORD_PTR got = 0;
      SendMessageTimeoutW(dialog_, WM_GETTEXT, 256, reinterpret_cast<LPARAM>(title), SMTO_ABORTIFHUNG, 500, &got);
      std::printf("file dialog found: \"%ls\"; its windows:", title);
      EnumChildWindows(dialog_, [](HWND w, LPARAM) -> BOOL {
        wchar_t cls[64] = {};
        GetClassNameW(w, cls, 64);
        std::printf(" %ls#%d%s", cls, GetDlgCtrlID(w), IsWindowVisible(w) ? "" : "(hidden)");
        return TRUE;
      }, 0);
      std::printf("\n");
      ChildSearch edit{L"Edit", 0};
      EnumChildWindows(dialog_, findChild, reinterpret_cast<LPARAM>(&edit));
      if (!edit.found) {
        PostMessageW(dialog_, WM_CLOSE, 0, 0);
        return finish("no-name-field");
      }
      SendMessageW(edit.found, WM_SETTEXT, 0, reinterpret_cast<LPARAM>(path_.c_str()));
      ChildSearch open{L"Button", IDOK};
      EnumChildWindows(dialog_, findChild, reinterpret_cast<LPARAM>(&open));
      if (open.found) PostMessageW(open.found, BM_CLICK, 0, 0);
      else PostMessageW(edit.found, WM_KEYDOWN, VK_RETURN, 0);
      state_ = State::Closing;
      startedAt_ = nowMs();
      return "";
    }
    if (!IsWindow(dialog_)) return finish("driven");
    if (nowMs() - startedAt_ > 15000) {
      PostMessageW(dialog_, WM_CLOSE, 0, 0);
      return finish("dialog-did-not-close");
    }
    return "";
  }

 private:
  enum class State { Idle, Looking, Closing };
  std::string finish(const char* result) {
    state_ = State::Idle;
    return result;
  }
  State state_ = State::Idle;
  std::wstring path_;
  HWND dialog_ = nullptr;
  long long startedAt_ = 0;
};

// ---- an image on the clipboard: a DIB (red above blue) and the PNG of the fixture, which is what a screenshot tool or a browser puts there ----
bool putImageOnClipboard(HWND owner, const std::string& png) {
  constexpr int w = 64, h = 64;
  std::string dib(sizeof(BITMAPINFOHEADER) + w * h * 4, '\0');
  auto* head = reinterpret_cast<BITMAPINFOHEADER*>(dib.data());
  head->biSize = sizeof(BITMAPINFOHEADER);
  head->biWidth = w;
  head->biHeight = h;  // bottom-up
  head->biPlanes = 1;
  head->biBitCount = 32;
  head->biCompression = BI_RGB;
  auto* px = reinterpret_cast<uint32_t*>(dib.data() + sizeof(BITMAPINFOHEADER));
  for (int row = 0; row < h; ++row)
    for (int x = 0; x < w; ++x) px[row * w + x] = row >= h / 2 ? 0x00FF0000u : 0x000000FFu;  // the top rows are the last ones: red; blue below
  bool opened = false;
  for (int i = 0; i < 50 && !opened; ++i) {
    opened = OpenClipboard(owner) != 0;
    if (!opened) Sleep(20);
  }
  if (!opened) return false;
  EmptyClipboard();
  auto put = [](UINT format, const std::string& bytes) {
    HGLOBAL mem = GlobalAlloc(GMEM_MOVEABLE, bytes.size());
    if (!mem) return false;
    std::memcpy(GlobalLock(mem), bytes.data(), bytes.size());
    GlobalUnlock(mem);
    if (!SetClipboardData(format, mem)) return GlobalFree(mem), false;
    return true;
  };
  const bool ok = put(CF_DIB, dib) && put(RegisterClipboardFormatW(L"PNG"), png);
  CloseClipboard();
  return ok;
}

bool nodeIsThere(const std::wstring& node) {
  wchar_t found[MAX_PATH] = {};
  return SearchPathW(nullptr, node.c_str(), L".exe", MAX_PATH, found, nullptr) != 0;
}

}  // namespace

int main() {
  setvbuf(stdout, nullptr, _IONBF, 0);
  const fs::path here = fs::path(__FILE__).parent_path();
  const fs::path appdata = kRoot / "appdata", work = kRoot / "work";
  const char* evidenceEnv = std::getenv("OTOMANCER_EVIDENCE_DIR");
  const fs::path evidence = evidenceEnv ? fs::path(evidenceEnv) : kRoot / "evidence";
  fs::create_directories(appdata / "Otomancer");
  fs::create_directories(work);
  fs::create_directories(evidence);
  _putenv_s("APPDATA", appdata.string().c_str());  // never the developer's own
  const std::string credentialName = "OtomancerImageTest/" + std::to_string(GetCurrentProcessId()) + "/keys";
  _putenv_s("OTOMANCER_KEYCHAIN_NAME", credentialName.c_str());  // never the player's own credentials
  _putenv_s("OTOMANCER_KEYCHAIN", "");                           // ctest sets "off" for every test; this one uses the real Credential Manager under its own name
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN", nullptr);
  _putenv_s("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", ("--remote-debugging-port=" + std::to_string(kDebugPort) + " --remote-allow-origins=*").c_str());

  const std::string version = webview2RuntimeVersion();
  std::printf("WebView2 runtime: %s\n", version.empty() ? "none in the registry" : version.c_str());
  if (!webview2RuntimeInstalled() || !nodeIsThere(L"node")) {
    if (std::getenv("OTOMANCER_REQUIRE_WEBVIEW2")) {
      std::fprintf(stderr, "no WebView2 runtime or no node, and this run requires them\n");
      return 1;
    }
    std::puts("skipped: no WebView2 runtime or no node");
    return 77;
  }

  // The settings and the key as a user who had set up an OpenAI-compatible endpoint would have them.
  const std::string origin = "http://127.0.0.1:" + std::to_string(kStandInPort);
  const std::string id = "endpoint:stand-in";
  spit(appdata / "Otomancer" / "settings.json",
       "{\"version\":1,\"provider\":\"" + id + "\",\"models\":{\"" + id + "\":\"stand-in-model\"},\"endpoints\":[{\"id\":\"" + id +
           "\",\"preset\":\"custom\",\"name\":\"Stand-in\",\"baseUrl\":\"" + origin + "/v1\"}]}");
  {
    KeyVault vault = KeyVault::openDefault();
    const auto written = vault.write("{\"version\":1,\"keys\":{\"" + id + "@" + origin + "\":\"sk-stand-in-KEY-7788\"}}");
    CHECK(written.ok && written.where == KeyVault::Where::Keychain);
    if (!written.ok) return 1;
  }
  // What the player picks and pastes.
  fs::copy_file(here / "fixtures" / "gps-rotated.jpg", work / "gps-rotated.jpg");
  fs::copy_file(here / "fixtures" / "red-over-blue.png", work / "red-over-blue.png");
  fs::copy_file(here / "fixtures" / "tiny.heic", work / "tiny.heic");

  // The driver.
  const fs::path driver = here / "webview2_image_driver.mjs";
  std::wstring command = L"node \"" + driver.wstring() + L"\" --port " + std::to_wstring(kStandInPort) + L" --cdp " + std::to_wstring(kDebugPort) + L" --work \"" +
                         work.wstring() + L"\" --evidence \"" + evidence.wstring() + L"\" --appdata \"" + appdata.wstring() + L"\" --fixtures \"" +
                         (here / "fixtures").wstring() + L"\" --webFixtures \"" + (here.parent_path().parent_path() / "web" / "test" / "fixtures").wstring() + L"\"";
  STARTUPINFOW startup{sizeof startup};
  startup.dwFlags = STARTF_USESTDHANDLES;
  startup.hStdInput = GetStdHandle(STD_INPUT_HANDLE);
  startup.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
  startup.hStdError = GetStdHandle(STD_ERROR_HANDLE);
  SetHandleInformation(startup.hStdOutput, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
  SetHandleInformation(startup.hStdError, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT);
  std::fflush(stdout);
  PROCESS_INFORMATION process{};
  if (!CreateProcessW(nullptr, command.data(), nullptr, nullptr, TRUE, 0, nullptr, nullptr, &startup, &process)) {
    std::fprintf(stderr, "cannot start node (error %lu)\n", GetLastError());
    return 1;
  }
  const auto stopDriver = [&] {
    if (WaitForSingleObject(process.hProcess, 0) == WAIT_TIMEOUT) TerminateProcess(process.hProcess, 3);  // only the driver this test started
  };
  const long long listeningBy = nowMs() + 30000;
  while (!fs::exists(work / "listening") && nowMs() < listeningBy && WaitForSingleObject(process.hProcess, 50) == WAIT_TIMEOUT) {
  }
  CHECK(fs::exists(work / "listening"));

  int exitCode = 3;
  {
    auto s = std::make_unique<Session>();
    CHECK(s->open(960, 600));
    bool floodSaid = false;
    const long long end = nowMs() + 420000;
    std::atomic<bool> finished{false};
    // What the driver asks of the machine, answered from a thread of its own: the file dialog is modal to the main thread.
    std::thread automation([&] {
      Dialog dialog;
      bool clipboardDone = false;
      while (!finished) {
        if (!dialog.active() && fs::exists(work / "want-dialog") && !fs::exists(work / "dialog-result")) {
          dialog.want(fs::path(slurp(work / "want-dialog")).wstring());
          fs::remove(work / "want-dialog");
        }
        if (dialog.active()) {
          const std::string result = dialog.step();
          if (!result.empty()) spit(work / "dialog-result", result);
        }
        if (!clipboardDone && fs::exists(work / "want-clipboard")) {
          clipboardDone = true;
          std::puts("putting an image on the clipboard");
          spit(work / "clipboard-result", putImageOnClipboard(s->parent, slurp(work / "red-over-blue.png")) ? "ok" : "clipboard-refused");
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(30));
      }
    });
    HANDLE mainThread = nullptr;
    DuplicateHandle(GetCurrentProcess(), GetCurrentThread(), GetCurrentProcess(), &mainThread, 0, FALSE, DUPLICATE_SAME_ACCESS);
    std::thread watchdog([&] {  // says where the main thread is when it stops answering, and ends a test whose loop is stuck for good
      unsigned long long last = g_beat;
      int stuckFor = 0;
      for (int i = 0; !finished; ++i) {
        std::this_thread::sleep_for(std::chrono::milliseconds(500));
        if (g_beat != last) {
          last = g_beat;
          stuckFor = 0;
          continue;
        }
        if (++stuckFor == 40) std::printf("[test] the main thread has not come round for 20 s (stage: %s):\n%s", g_stage.load(), stackOf(mainThread).c_str());
        if (stuckFor > 40 && WaitForSingleObject(process.hProcess, 0) == WAIT_OBJECT_0) {
          std::puts("[test] the driver is done and the main thread is stuck: ending the test");
          TerminateProcess(GetCurrentProcess(), 5);
        }
      }
    });
    while (nowMs() < end) {
      g_stage = "message loop";
      ++g_beat;
      MSG msg;
      // At most a few hundred messages per pass: a window that keeps the queue full (a modal dialog of the browser's, say) must not keep
      // this loop from answering the driver. What it was is told once, for the log.
      int handled = 0;
      std::map<UINT, int> kinds;
      while (handled < 300 && PeekMessageW(&msg, nullptr, 0, 0, PM_REMOVE)) {
        ++handled;
        ++kinds[msg.message];
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
      }
      if (handled == 300 && !floodSaid) {
        floodSaid = true;
        std::printf("[test] the message queue stayed full; kinds:");
        for (const auto& [kind, n] : kinds) std::printf(" 0x%04x x%d", static_cast<unsigned>(kind), n);
        std::printf("\n");
      }
      g_stage = "tick";
      s->tick();
      g_stage = "mailboxes";
      DWORD code = 0;
      if (WaitForSingleObject(process.hProcess, 0) == WAIT_OBJECT_0) {
        GetExitCodeProcess(process.hProcess, &code);
        exitCode = static_cast<int>(code);
        break;
      }
      g_stage = "waiting";
      MsgWaitForMultipleObjects(0, nullptr, FALSE, 10, QS_ALLINPUT);
    }
    finished = true;
    watchdog.join();
    automation.join();
    g_stage = "closing the window";
    stopDriver();
  }
  std::printf("the driver exited with %d\n", exitCode);
  g_stage = "cleaning up";
  CHECK(exitCode == 0);
  KeyVault::openDefault().clear();  // the test's own credentials
  std::error_code ignored;
  if (!evidenceEnv) std::printf("evidence: %s\n", evidence.string().c_str());
  else fs::remove_all(kRoot / "appdata", ignored);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("webview2 image test passed");
  return 0;
}
