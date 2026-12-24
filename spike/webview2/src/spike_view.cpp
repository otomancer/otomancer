#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "spike_view.h"

#include <windows.h>

#include <cstdio>
#include <memory>
#include <string>

#include "choc/gui/choc_WebView.h"
#include "page.h"

extern "C" IMAGE_DOS_HEADER __ImageBase;  // MSVC: this module (the plugin DLL or the helper exe)

namespace wv2spike {
namespace {

std::wstring wide(const std::string& s) {
  if (s.empty()) return {};
  const int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0);
  std::wstring w(static_cast<size_t>(n), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), w.data(), n);
  return w;
}

std::string jsonString(const std::string& s) {
  std::string out = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (static_cast<unsigned char>(c) < 0x20) out += ' ';
    else out += c;
  }
  return out + "\"";
}

// The installed WebView2 runtime's version from the registry, as Microsoft documents (empty: none found).
std::string runtimeVersion() {
  static const wchar_t* key = L"SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
  struct Where { HKEY root; REGSAM view; const char* name; };
  const Where places[] = {{HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY, "HKLM32"}, {HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY, "HKLM64"},
                          {HKEY_CURRENT_USER, 0, "HKCU"}};
  for (const auto& p : places) {
    HKEY k = nullptr;
    if (RegOpenKeyExW(p.root, key, 0, KEY_READ | p.view, &k) != ERROR_SUCCESS) continue;
    wchar_t value[128] = {};
    DWORD size = sizeof(value) - sizeof(wchar_t), type = 0;
    const bool ok = RegQueryValueExW(k, L"pv", nullptr, &type, reinterpret_cast<BYTE*>(value), &size) == ERROR_SUCCESS && type == REG_SZ;
    RegCloseKey(k);
    if (ok && value[0] && std::wstring(value) != L"0.0.0.0") {
      const int n = WideCharToMultiByte(CP_UTF8, 0, value, -1, nullptr, 0, nullptr, nullptr);
      std::string s(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
      WideCharToMultiByte(CP_UTF8, 0, value, -1, s.data(), n, nullptr, nullptr);
      return s + " (" + p.name + ")";
    }
  }
  return {};
}

std::string envOverride() {
  wchar_t buf[1024] = {};
  const DWORD n = GetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", buf, 1024);
  if (n == 0 || n >= 1024) return {};
  std::string s(static_cast<size_t>(n) * 3, '\0');
  const int m = WideCharToMultiByte(CP_UTF8, 0, buf, static_cast<int>(n), s.data(), static_cast<int>(s.size()), nullptr, nullptr);
  s.resize(static_cast<size_t>(m > 0 ? m : 0));
  return s;
}

constexpr UINT_PTR kTimer = 1;
constexpr int kTimerMs = 500;
constexpr int kNotReadyAfterMs = 6000;

}  // namespace

void spikeLog(const std::string& line) {
  wchar_t dir[MAX_PATH] = {};
  if (!GetTempPathW(MAX_PATH, dir)) return;
  const std::wstring path = std::wstring(dir) + L"otomancer-wv2spike.log";
  if (FILE* f = _wfopen(path.c_str(), L"ab")) {
    SYSTEMTIME t;
    GetLocalTime(&t);
    std::fprintf(f, "%02d:%02d:%02d.%03d pid %lu tid %lu  %s\n", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, GetCurrentProcessId(),
                 GetCurrentThreadId(), line.c_str());
    std::fclose(f);
  }
}

struct SpikeView::Impl {
  std::string model;
  int instance;
  std::unique_ptr<choc::ui::WebView> view;
  HWND parent = nullptr;
  HWND viewWnd = nullptr;
  HWND notice = nullptr;   // a plain control over the parent that says why there is no page
  HWND timerWnd = nullptr;  // message-only window that owns the timer
  std::wstring timerClass;
  int width = 0, height = 0, waited = 0;
  bool ready = false;
  ULONGLONG lastFocusCall = 0;
  std::string policy = "release", target = "parent", runtime, override_;

  HWND focusTarget() const {
    if (target == "root") return GetAncestor(parent, GA_ROOT);
    return parent;
  }

  std::string info() const {
    std::string s = "{\"model\":" + jsonString(model) + ",\"instance\":" + std::to_string(instance) +
                    ",\"pid\":" + std::to_string(GetCurrentProcessId()) + ",\"attached\":" +
                    ((viewWnd && GetParent(viewWnd) == parent) ? "true" : "false") + ",\"runtime\":" +
                    jsonString(runtime.empty() ? "NOT FOUND in the registry" : runtime) + ",\"override\":" + jsonString(override_) + "}";
    return s;
  }

  void showNotice(const std::string& text) {
    if (notice || !parent) return;
    notice = CreateWindowExW(0, L"STATIC", wide(text).c_str(), WS_CHILD | WS_VISIBLE | SS_LEFT, 0, 0, width, height, parent, nullptr,
                             GetModuleHandleW(nullptr), nullptr);
    spikeLog("notice shown: " + text);
  }

  void tick() {
    waited += kTimerMs;
    if (view && view->isReady() && !ready) { ready = true; spikeLog("webview ready after about " + std::to_string(waited) + " ms"); }
    if (ready && notice) { DestroyWindow(notice); notice = nullptr; spikeLog("page came up late: notice removed"); return; }
    if (ready || notice) return;
    if (waited >= kNotReadyAfterMs) {
      showNotice(std::string("WebView2 spike (") + model + "): the page did not start after " + std::to_string(waited / 1000) +
                 " s.\r\n\r\nWebView2 runtime in the registry: " + (runtime.empty() ? "NOT FOUND" : runtime) +
                 "\r\nloadedOK: " + (view && view->loadedOK() ? "yes" : "no") + "\r\nWEBVIEW2_BROWSER_EXECUTABLE_FOLDER: " +
                 (override_.empty() ? "(not set)" : override_) +
                 "\r\n\r\nThis is what a plugin could say to a user who has no runtime (a real Plugin would also link the installer).");
    }
  }

  static LRESULT CALLBACK timerProc(HWND h, UINT m, WPARAM w, LPARAM l) {
    if (m == WM_TIMER) {
      if (auto* self = reinterpret_cast<Impl*>(GetWindowLongPtrW(h, GWLP_USERDATA))) self->tick();
      return 0;
    }
    return DefWindowProcW(h, m, w, l);
  }
};

SpikeView::SpikeView(std::string model, int instance) : impl_(new Impl) {
  impl_->model = std::move(model);
  impl_->instance = instance;
  impl_->runtime = runtimeVersion();
  impl_->override_ = envOverride();
  spikeLog("create model=" + impl_->model + " instance=" + std::to_string(instance) + " runtime=" +
           (impl_->runtime.empty() ? "none" : impl_->runtime) + " override=" + impl_->override_);

  // One window class per instance, unregistered with it: a plugin DLL that is unloaded must leave no class pointing into it.
  impl_->timerClass = L"WV2SpikeTimer" + std::to_wstring(reinterpret_cast<uintptr_t>(impl_));
  WNDCLASSW wc = {};
  wc.lpfnWndProc = Impl::timerProc;
  wc.hInstance = reinterpret_cast<HINSTANCE>(&__ImageBase);
  wc.lpszClassName = impl_->timerClass.c_str();
  RegisterClassW(&wc);
  impl_->timerWnd = CreateWindowExW(0, wc.lpszClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, wc.hInstance, nullptr);
  if (impl_->timerWnd) {
    SetWindowLongPtrW(impl_->timerWnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(impl_));
    SetTimer(impl_->timerWnd, kTimer, kTimerMs, nullptr);
  }

  choc::ui::WebView::Options options;
  options.enableDebugMode = true;  // F12 / right-click > Inspect while checking
  options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
    if (path == "/" || path.empty()) return choc::ui::WebView::Options::Resource(std::string_view(kPage), "text/html");
    return std::nullopt;
  };
  Impl* self = impl_;
  options.webviewIsReady = [self](choc::ui::WebView& v) {
    spikeLog("webviewIsReady");
    self->ready = true;
    v.bind("spikeInfo", [self](const choc::value::ValueView&) -> choc::value::Value { return choc::value::createString(self->info()); });
    v.bind("spikeOption", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() == 2 && a[0].isString() && a[1].isString()) {
        self->policy = std::string(a[0].getString());
        self->target = std::string(a[1].getString());
        spikeLog("option policy=" + self->policy + " target=" + self->target);
      }
      return {};
    });
    v.bind("spikeFocus", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() != 1 || !a[0].isBool() || !self->parent || !self->viewWnd) return {};
      if (a[0].getBool()) {
        // SetFocus makes choc ask WebView2 to take the focus, which fires focusin in the page, which calls this again: a loop unless
        // this does nothing when the focus is already in the view, and at most one SetFocus in 500 ms.
        const HWND now = GetFocus();
        if (now && (now == self->viewWnd || IsChild(self->viewWnd, now))) return {};
        const ULONGLONG tick = GetTickCount64();
        if (tick - self->lastFocusCall < 500) return {};
        self->lastFocusCall = tick;
        SetFocus(self->viewWnd);  // choc's window passes the focus on to WebView2
        spikeLog("focus to the page (a text field)");
      } else if (self->policy == "release") {
        HWND to = self->focusTarget();
        const HWND was = SetFocus(to);
        spikeLog(std::string("focus released to ") + self->target + (was || GetFocus() == to ? " (ok)" : " (SetFocus returned null, error " +
                                                                                                        std::to_string(GetLastError()) + ")"));
      }
      return {};
    });
    v.bind("spikeKey", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() != 2 || !a[1].isBool() || !self->parent) return {};
      const bool down = a[1].getBool();
      const UINT scan = MapVirtualKeyW(VK_SPACE, MAPVK_VK_TO_VSC);
      const LPARAM lp = 1 | (static_cast<LPARAM>(scan) << 16) | (down ? 0 : (static_cast<LPARAM>(0xC0000000)));
      const BOOL ok = PostMessageW(self->focusTarget(), down ? WM_KEYDOWN : WM_KEYUP, VK_SPACE, lp);
      spikeLog(std::string("space ") + (down ? "down" : "up") + " posted to the host: " + (ok ? "ok" : "failed"));
      return {};
    });
  };
  impl_->view = std::make_unique<choc::ui::WebView>(options);
  impl_->viewWnd = impl_->view->loadedOK() ? static_cast<HWND>(impl_->view->getViewHandle()) : nullptr;
  spikeLog(std::string("WebView constructed, loadedOK=") + (impl_->view->loadedOK() ? "yes" : "no"));
}

SpikeView::~SpikeView() {
  spikeLog("destroy model=" + impl_->model + " instance=" + std::to_string(impl_->instance));
  if (impl_->timerWnd) { KillTimer(impl_->timerWnd, kTimer); DestroyWindow(impl_->timerWnd); }
  UnregisterClassW(impl_->timerClass.c_str(), reinterpret_cast<HINSTANCE>(&__ImageBase));
  spikeLog("destroy: timer window gone, destroying the webview");
  impl_->view.reset();
  spikeLog("destroy: webview destroyed");
  if (impl_->notice) DestroyWindow(impl_->notice);
  spikeLog("destroy: done");
  delete impl_;
}

void SpikeView::attach(SpikeHwnd parent, int width, int height) {
  impl_->parent = parent;
  impl_->width = width;
  impl_->height = height;
  if (HWND v = impl_->viewWnd) {
    LONG_PTR style = GetWindowLongPtrW(v, GWL_STYLE);
    style = (style & ~static_cast<LONG_PTR>(WS_POPUP)) | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
    SetWindowLongPtrW(v, GWL_STYLE, style);
    SetParent(v, parent);
    SetWindowPos(v, nullptr, 0, 0, width, height, SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    spikeLog(std::string("attached to ") + std::to_string(reinterpret_cast<uintptr_t>(parent)) + ", parent now " +
             (GetParent(v) == parent ? "the host's window" : "NOT the host's window") + ", error " + std::to_string(GetLastError()));
  }
}

void SpikeView::resize(int width, int height) {
  impl_->width = width;
  impl_->height = height;
  if (impl_->viewWnd) SetWindowPos(impl_->viewWnd, nullptr, 0, 0, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
  if (impl_->notice) SetWindowPos(impl_->notice, nullptr, 0, 0, width, height, SWP_NOZORDER | SWP_NOACTIVATE);
}

void SpikeView::setVisible(bool visible) {
  if (impl_->viewWnd) ShowWindow(impl_->viewWnd, visible ? SW_SHOWNA : SW_HIDE);
  if (impl_->notice) ShowWindow(impl_->notice, visible ? SW_SHOWNA : SW_HIDE);
}

}  // namespace wv2spike
