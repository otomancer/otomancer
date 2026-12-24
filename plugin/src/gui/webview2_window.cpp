// Windows' WindowBackend (docs/plugin-window.md, Windows): choc's WebView2 view lives in the Plugin host's own process, as a child window of
// the host's (ADR 0006, spike #29). There is no child process and no socket: the page's lines are queued by the webview's binding and
// handed over by `pump`; the instance's lines are sent to the page by `flush`.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "webview2_window.h"

#include <windows.h>
#include <shellapi.h>

#include <cstring>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "library_folder.h"  // userDataFolder
#include "ui_assets.h"

namespace otomancer {

namespace {

constexpr size_t kMaxLine = 64u << 20;  // a line longer than this is not a message; as much kept for a page that does not take it

std::string narrow(const wchar_t* text) {
  const int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, text, -1, s.data(), n, nullptr, nullptr);
  return s;
}

// Sets a variable of the process for as long as the object lives. WebView2's loader reads WEBVIEW2_USER_DATA_FOLDER when the webview is
// made (choc has no option for the folder: it names it after the host's executable), so it is set around that call and the host's own
// environment is left as it was.
class ScopedEnvironment {
 public:
  ScopedEnvironment(const wchar_t* name, const std::wstring& value) : name_(name) {
    const DWORD n = GetEnvironmentVariableW(name, nullptr, 0);
    if (n != 0) {  // already set by the player or the host: theirs stands
      active_ = false;
      return;
    }
    active_ = SetEnvironmentVariableW(name, value.c_str()) != FALSE;
  }
  ~ScopedEnvironment() {
    if (active_) SetEnvironmentVariableW(name_, nullptr);
  }
  ScopedEnvironment(const ScopedEnvironment&) = delete;
  ScopedEnvironment& operator=(const ScopedEnvironment&) = delete;

 private:
  const wchar_t* name_;
  bool active_ = false;
};

// choc never closes the WebView2 controller, and handlers whose code lives in this module stay registered with it for a while after the
// window is gone: if the host unloaded the Plugin then, WebView2 would call into unmapped code. So once a window has been made the module
// stays loaded until the process ends.
void keepThisModuleLoaded() {
  static bool done = false;
  if (done) return;
  HMODULE ignored = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&keepThisModuleLoaded), &ignored);
  done = true;
}

// Keys and gestures of a browser that would take the player out of the app or drop what it holds (F5 and Ctrl+R reload the page, which
// would lose a Prompt and a running Generation; the context menu and zoom change what the page looks like and offer a way out). The page
// is an instrument panel: none of it is wanted.
constexpr const char* kNoBrowserChrome = R"((function() {
  const block = (e) => { e.preventDefault(); };
  window.addEventListener('contextmenu', block, true);
  window.addEventListener('wheel', (e) => { if (e.ctrlKey) block(e); }, { capture: true, passive: false });
  window.addEventListener('keydown', (e) => {
    const k = e.key;
    const reload = k === 'F5' || ((e.ctrlKey || e.metaKey) && (k === 'r' || k === 'R'));
    const zoom = (e.ctrlKey || e.metaKey) && (k === '+' || k === '-' || k === '=' || k === '0' || k === '_');
    const other = k === 'F3' || k === 'F7' || k === 'F12' || ((e.ctrlKey || e.metaKey) && ['p', 'P', 's', 'S', 'u', 'U', 'f', 'F', 'g', 'G', 'o', 'O', 'n', 'N', 'j', 'J', 'h', 'H', 'd', 'D'].includes(k));
    if (reload || zoom || other) block(e);
  }, true);
})();)";

class WebView2Window final : public WindowBackend {
 public:
  WebView2Window(std::function<bool()> runtimeInstalled, unsigned notReadyAfterMs) : runtimeInstalled_(std::move(runtimeInstalled)), notReadyAfterMs_(notReadyAfterMs) {}
  ~WebView2Window() override { detach(); }

  const char* api() const override { return CLAP_WINDOW_API_WIN32; }

  bool attach(const clap_window* window, WindowSize size) override {
    detach();
    if (!window || !window->win32 || std::strcmp(window->api, CLAP_WINDOW_API_WIN32) != 0) return false;
    if (!runtimeInstalled_()) return false;  // the Plugin plays on; what to tell the player is #32's
    const HWND parent = static_cast<HWND>(window->win32);
    if (!IsWindow(parent)) return false;

    choc::ui::WebView::Options options;
    options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
      const std::string clean = path.substr(0, path.find_first_of("?#"));
      const UiAsset* asset = uiAsset(clean.c_str());
      if (!asset) return std::nullopt;
      return choc::ui::WebView::Options::Resource(std::string_view(reinterpret_cast<const char*>(asset->data), asset->size), asset->mime);
    };
    // The page never leaves the app: a link out opens in the browser (https only), and nothing else is followed, so the window can never
    // be navigated away from the page that holds the player's work.
    options.shouldAllowRequest = [this](const choc::ui::WebView::Options::Request& request) {
      const bool fromThePlayer = request.type == choc::ui::WebView::Options::Request::Type::newWindow || request.isMainFrame;
      if (fromThePlayer && request.uri.rfind("https://", 0) == 0 && links_.size() < 4) links_.push_back(request.uri);
      return false;
    };
    // `bind` needs the webview ready (choc's WebView2 is made asynchronously), and the page has to find the binding when it starts: the
    // page is loaded again once the bindings exist, so that the first document has them whatever the order of the two was.
    options.webviewIsReady = [this](choc::ui::WebView& v) {
      v.bind("otomancerSend", [this](const choc::value::ValueView& args) -> choc::value::Value {
        if (args.size() == 1 && args[0].isString()) {
          const std::string_view line = args[0].getString();
          if (!line.empty() && line.front() == '{' && line.size() <= kMaxLine && queuedBytes_ <= kMaxLine) {  // only the page's messages
            fromPage_.emplace_back(line);
            queuedBytes_ += line.size();
          }
        }
        return {};
      });
      v.bind("otomancerKeyboard", [this](const choc::value::ValueView& args) -> choc::value::Value {
        if (args.size() == 1 && args[0].isBool()) typing(args[0].getBool());
        return {};
      });
      v.addInitScript(kNoBrowserChrome);
      v.navigate({});
      ready_ = true;
    };

    keepThisModuleLoaded();
    attachedAt_ = GetTickCount64();
    const std::filesystem::path folder = userDataFolder();
    {
      ScopedEnvironment dataFolder(L"WEBVIEW2_USER_DATA_FOLDER", folder.empty() ? std::wstring() : (folder / "WebView2").wstring());
      view_ = std::make_unique<choc::ui::WebView>(options);
    }
    if (!view_->loadedOK()) {
      view_.reset();
      return false;
    }
    hwnd_ = static_cast<HWND>(view_->getViewHandle());
    if (!hwnd_) {
      view_.reset();
      return false;
    }
    parent_ = parent;
    size_ = parentSize_ = size;
    LONG_PTR style = GetWindowLongPtrW(hwnd_, GWL_STYLE);
    style = (style & ~static_cast<LONG_PTR>(WS_POPUP)) | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
    SetWindowLongPtrW(hwnd_, GWL_STYLE, style);
    SetParent(hwnd_, parent_);
    SetWindowPos(hwnd_, nullptr, 0, 0, static_cast<int>(size.width), static_cast<int>(size.height), SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    parentSize_ = clientSizeOfParent().value_or(size);
    return true;
  }

  void detach() override {
    // The view's window goes with it; its callbacks (which point here) go with the view.
    view_.reset();
    hwnd_ = nullptr;
    parent_ = nullptr;
    ready_ = false;
    typing_ = false;
    fromPage_.clear();
    links_.clear();
    queuedBytes_ = 0;
    out_.clear();
    outBytes_ = 0;
    unreachable_ = false;
  }

  bool show() override {
    if (!hwnd_) return false;
    ShowWindow(hwnd_, SW_SHOWNA);
    return true;
  }
  bool hide() override {
    if (!hwnd_) return false;
    typing_ = false;
    ShowWindow(hwnd_, SW_HIDE);
    return true;
  }
  bool setSize(WindowSize size) override {
    if (!hwnd_) return false;
    size_ = size;
    SetWindowPos(hwnd_, nullptr, 0, 0, static_cast<int>(size.width), static_cast<int>(size.height), SWP_NOZORDER | SWP_NOACTIVATE);
    // The host's window is what the host says it is now: its next change is a change, this one is not.
    parentSize_ = clientSizeOfParent().value_or(parentSize_);
    return true;
  }

  void toPage(std::string_view line) override {
    if (!view_) return;
    out_.emplace_back(line);
    outBytes_ += line.size();
  }

  void flush() override {
    if (!view_) return;
    if (ready_) {
      for (const std::string& line : out_)
        view_->evaluateJavascript("window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");");
      out_.clear();
      outBytes_ = 0;
    } else if (outBytes_ > kMaxLine) {  // the page is not up yet and a great deal waits for it: nothing is kept for ever
      out_.clear();
      outBytes_ = 0;
      unreachable_ = true;
    }
  }

  WindowStatus pump(WindowEvents& events) override {
    if (!view_) return WindowStatus::Unreachable;
    std::vector<std::string> lines;
    lines.swap(fromPage_);  // first: what the page wrote before it went is still its last word
    queuedBytes_ = 0;
    for (const std::string& line : lines) events.fromPage(line);
    if (!view_) return WindowStatus::Unreachable;  // the instance closed the window while it was told
    if (!IsWindow(hwnd_) || !IsWindow(parent_)) return WindowStatus::Gone;  // the host destroyed its window under us
    if (const std::optional<WindowSize> now = clientSizeOfParent(); now && (now->width != parentSize_.width || now->height != parentSize_.height)) {
      parentSize_ = *now;
      if (now->width != size_.width || now->height != size_.height) {
        size_ = *now;
        SetWindowPos(hwnd_, nullptr, 0, 0, static_cast<int>(now->width), static_cast<int>(now->height), SWP_NOZORDER | SWP_NOACTIVATE);
        events.resized(*now);
      }
    }
    for (const std::string& link : links_) {  // out of the webview's handler, in the main thread's own time
      const int n = MultiByteToWideChar(CP_UTF8, 0, link.c_str(), -1, nullptr, 0);
      std::wstring wide(static_cast<size_t>(n > 0 ? n : 1), L'\0');
      if (n > 0 && MultiByteToWideChar(CP_UTF8, 0, link.c_str(), -1, wide.data(), n) > 0) ShellExecuteW(nullptr, L"open", wide.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
    }
    links_.clear();
    // A page that has not started in time (a runtime that cannot start, or none that works) is not there: the channel is as good as closed.
    // A page that comes late makes this open again.
    const bool late = !ready_ && GetTickCount64() - attachedAt_ > notReadyAfterMs_;
    return unreachable_ || late ? WindowStatus::Unreachable : WindowStatus::Open;
  }

 private:
  std::optional<WindowSize> clientSizeOfParent() const {
    RECT r{};
    if (!parent_ || !GetClientRect(parent_, &r) || r.right <= r.left || r.bottom <= r.top) return std::nullopt;  // minimised or hidden: no size
    return WindowSize{static_cast<uint32_t>(r.right - r.left), static_cast<uint32_t>(r.bottom - r.top)};
  }

  // The page wants the computer keyboard (a text field has focus). Focusing the webview makes the page's own `focusin` say so again, which
  // would focus it again: so it is done once for a field, and not at all when the focus is already inside the webview.
  void typing(bool wanted) {
    if (!wanted) {
      typing_ = false;
      return;
    }
    if (typing_ || !hwnd_) return;
    typing_ = true;
    const HWND focus = GetFocus();
    if (focus && (focus == hwnd_ || IsChild(hwnd_, focus))) return;
    SetFocus(hwnd_);  // choc passes the focus on to WebView2
  }

  std::function<bool()> runtimeInstalled_;
  unsigned notReadyAfterMs_;
  ULONGLONG attachedAt_ = 0;
  std::vector<std::string> links_;  // https links the page asked to open, opened by `pump` (not inside the webview's own handler)
  std::unique_ptr<choc::ui::WebView> view_;
  HWND hwnd_ = nullptr;
  HWND parent_ = nullptr;
  WindowSize size_{0, 0};        // the webview's size
  WindowSize parentSize_{0, 0};  // the host's window as last seen
  bool ready_ = false;
  bool typing_ = false;
  bool unreachable_ = false;
  std::vector<std::string> fromPage_;  // what the page wrote since the last pump
  size_t queuedBytes_ = 0;
  std::vector<std::string> out_;  // what the instance wrote since the last flush (or while the page was not up yet)
  size_t outBytes_ = 0;
};

}  // namespace

std::string webview2RuntimeVersion() {
  static const wchar_t* key = L"SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
  struct Where {
    HKEY root;
    REGSAM view;
  };
  const Where places[] = {{HKEY_LOCAL_MACHINE, KEY_WOW64_32KEY}, {HKEY_LOCAL_MACHINE, KEY_WOW64_64KEY}, {HKEY_CURRENT_USER, 0}};
  for (const Where& p : places) {
    HKEY k = nullptr;
    if (RegOpenKeyExW(p.root, key, 0, KEY_READ | p.view, &k) != ERROR_SUCCESS) continue;
    wchar_t value[128] = {};
    DWORD size = sizeof(value) - sizeof(wchar_t), type = 0;
    const bool ok = RegQueryValueExW(k, L"pv", nullptr, &type, reinterpret_cast<BYTE*>(value), &size) == ERROR_SUCCESS && type == REG_SZ;
    RegCloseKey(k);
    if (ok && value[0] && std::wstring(value) != L"0.0.0.0") return narrow(value);
  }
  return {};
}

bool webview2RuntimeInstalled() {
  wchar_t folder[8] = {};
  if (GetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", folder, 8) != 0) return true;
  return !webview2RuntimeVersion().empty();
}

std::unique_ptr<WindowBackend> makeWebView2Window(std::function<bool()> runtimeInstalled, unsigned notReadyAfterMs) {
  return std::make_unique<WebView2Window>(std::move(runtimeInstalled), notReadyAfterMs);
}

std::unique_ptr<WindowBackend> makeWindowBackend() { return makeWebView2Window(webview2RuntimeInstalled); }
bool windowAvailable() { return true; }

}  // namespace otomancer
