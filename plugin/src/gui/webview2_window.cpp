// Windows' WindowBackend (docs/plugin-window.md, Windows): choc's WebView2 view lives in the Plugin host's own process, as a child window of
// the host's (ADR 0006, spike #29). There is no child process and no socket: the page's lines are queued by the webview's binding and
// handed over by `pump`; the instance's lines are sent to the page by `flush`.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include "webview2_window.h"

#include <windows.h>
#include <objbase.h>
#include <shellapi.h>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <thread>
#include <cwchar>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "library_folder.h"  // userDataFolder
#include "ui_assets.h"
#include "ui_log.h"
#include "window_message.h"

namespace otomancer {

namespace {

constexpr size_t kMaxLine = 64u << 20;  // a line longer than this is not a message; as much kept for a page that does not take it

std::string narrow(const wchar_t* text) {
  const int n = WideCharToMultiByte(CP_UTF8, 0, text, -1, nullptr, 0, nullptr, nullptr);
  std::string s(static_cast<size_t>(n > 0 ? n - 1 : 0), '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, text, -1, s.data(), n, nullptr, nullptr);
  return s;
}

// --- the diagnostic log (ui_log.h): handles, rectangles and visibility, never what the page says ---

const char* apartmentName() {
  APTTYPE type = APTTYPE_CURRENT;
  APTTYPEQUALIFIER qualifier = APTTYPEQUALIFIER_NONE;
  if (FAILED(CoGetApartmentType(&type, &qualifier))) return "none (COM not initialised on this thread)";
  switch (type) {
    case APTTYPE_STA: return "STA";
    case APTTYPE_MTA: return "MTA";
    case APTTYPE_NA: return "NA";
    case APTTYPE_MAINSTA: return "main STA";
    default: return "other";
  }
}

// "<name> hwnd=0x.. valid=1 visible=1 style=0x.. screen=(l,t,r,b) client=WxH parent=0x.. thread=N process=N" for a window, or why there is none.
std::string windowText(const char* name, HWND w) {
  char text[400];
  if (!w) {
    std::snprintf(text, sizeof text, "%s hwnd=null", name);
    return text;
  }
  if (!IsWindow(w)) {
    std::snprintf(text, sizeof text, "%s hwnd=%p valid=0", name, static_cast<void*>(w));
    return text;
  }
  RECT screen{}, client{};
  GetWindowRect(w, &screen);
  GetClientRect(w, &client);
  DWORD process = 0;
  const DWORD thread = GetWindowThreadProcessId(w, &process);
  std::snprintf(text, sizeof text, "%s hwnd=%p valid=1 visible=%d style=0x%lx screen=(%ld,%ld,%ld,%ld) client=%ldx%ld parent=%p thread=%lu process=%lu", name,
                static_cast<void*>(w), IsWindowVisible(w) ? 1 : 0, static_cast<unsigned long>(GetWindowLongPtrW(w, GWL_STYLE)), screen.left, screen.top,
                screen.right, screen.bottom, client.right - client.left, client.bottom - client.top, static_cast<void*>(GetParent(w)), static_cast<unsigned long>(thread),
                static_cast<unsigned long>(process));
  return text;
}

// A request's address cut after the host name: the log says where a navigation went, not what it asked.
std::string originOf(const std::string& uri) {
  size_t slashes = 0, at = 0;
  for (; at < uri.size() && slashes < 3; ++at)
    if (uri[at] == '/') ++slashes;
  return uri.substr(0, std::min<size_t>(at, 80));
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
  bool set() const { return active_; }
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


std::wstring widen(const std::string& text) {
  const int n = MultiByteToWideChar(CP_UTF8, 0, text.c_str(), -1, nullptr, 0);
  std::wstring wide(static_cast<size_t>(n > 0 ? n : 1), L'\0');
  if (n > 0) MultiByteToWideChar(CP_UTF8, 0, text.c_str(), -1, wide.data(), n);
  wide.resize(wcslen(wide.c_str()));
  return wide;
}

// Display scaling. `GetDpiForWindow` and `GetDpiForSystem` are Windows 10 (1607) and later: looked up, so that the Plugin still loads
// on what is older (a WebView2 needs Windows 10, but the loader must not depend on a newer user32). For a process that is not DPI aware
// both answer 96, and Windows scales the window itself: the Plugin's pixels are then the scaled ones and the scale is 1.
double dpiToScale(UINT dpi) { return dpi >= 96 ? dpi / 96.0 : 1.0; }
double scaleOfWindow(HWND window) {
  using Fn = UINT(WINAPI*)(HWND);
  static const Fn fn = reinterpret_cast<Fn>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetDpiForWindow"));
  return fn && window && IsWindow(window) ? dpiToScale(fn(window)) : 0;
}
double scaleOfSystem() {
  using Fn = UINT(WINAPI*)();
  static const Fn fn = reinterpret_cast<Fn>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetDpiForSystem"));
  if (fn) return dpiToScale(fn());
  HDC dc = GetDC(nullptr);
  const int dpi = dc ? GetDeviceCaps(dc, LOGPIXELSX) : 96;
  if (dc) ReleaseDC(nullptr, dc);
  return dpiToScale(static_cast<UINT>(dpi));
}

// Opens a link in the default browser, off the main thread: ShellExecute can wait on the shell (a slow association, a security prompt, a network
// share), and this is the DAW's user interface thread. The thread needs COM; the code it runs is in this module, which is pinned
// (`keepThisModuleLoaded`, called by `attach` before anything here is used), so a host that unloads plugins cannot pull it from under it.
void openLink(std::wstring url) {
  try {
    std::thread([url = std::move(url)] {
      const bool com = SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE));
      ShellExecuteW(nullptr, L"open", url.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
      if (com) CoUninitialize();
    }).detach();
  } catch (const std::exception&) {  // no thread to be had: the link is not opened, the host goes on
  }
}

// The window that says what is wrong in place of the page (webview2Message): the text, centred, and a click anywhere opens the page the
// text names. It takes no keyboard focus, so the Plugin host keeps its keys.
struct MessageState {
  std::wstring text, url;
  HFONT font = nullptr;
  double scale = 1;
  bool pressed = false;  // the button went down in this window: a release is a click only then
};

LRESULT CALLBACK messageProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  auto* state = reinterpret_cast<MessageState*>(GetWindowLongPtrW(window, GWLP_USERDATA));
  switch (message) {
    case WM_ERASEBKGND:
      return 1;
    case WM_PAINT: {
      PAINTSTRUCT paint;
      HDC dc = BeginPaint(window, &paint);
      RECT area{};
      GetClientRect(window, &area);
      FillRect(dc, &area, GetSysColorBrush(COLOR_WINDOW));
      if (state) {
        const int margin = static_cast<int>(24 * state->scale);
        RECT box = area;
        InflateRect(&box, -margin, -margin);
        HGDIOBJ old = SelectObject(dc, state->font ? state->font : GetStockObject(DEFAULT_GUI_FONT));
        SetBkMode(dc, TRANSPARENT);
        SetTextColor(dc, GetSysColor(COLOR_WINDOWTEXT));
        RECT wanted = box;
        DrawTextW(dc, state->text.c_str(), -1, &wanted, DT_WORDBREAK | DT_NOPREFIX | DT_CENTER | DT_CALCRECT);
        const int spare = (box.bottom - box.top) - (wanted.bottom - wanted.top);
        if (spare > 0) OffsetRect(&box, 0, spare / 2);
        DrawTextW(dc, state->text.c_str(), -1, &box, DT_WORDBREAK | DT_NOPREFIX | DT_CENTER);
        SelectObject(dc, old);
      }
      EndPaint(window, &paint);
      return 0;
    }
    case WM_SIZE:
      InvalidateRect(window, nullptr, FALSE);
      return 0;
    case WM_SETCURSOR:
      SetCursor(LoadCursorW(nullptr, MAKEINTRESOURCEW(32649) /* IDC_HAND: the macro is the narrow-string one here */));
      return TRUE;
    case WM_LBUTTONDOWN:
      if (state) {
        state->pressed = true;
        SetCapture(window);
      }
      return 0;
    case WM_LBUTTONUP:
      if (state && state->pressed) {
        state->pressed = false;
        ReleaseCapture();
        RECT area{};
        GetClientRect(window, &area);
        const POINT at{static_cast<short>(LOWORD(lParam)), static_cast<short>(HIWORD(lParam))};  // released over the window, not dragged off it
        if (PtInRect(&area, at) && !state->url.empty()) openLink(state->url);
      }
      return 0;
    case WM_CAPTURECHANGED:
      if (state) state->pressed = false;
      return 0;
    case WM_NCDESTROY:
      if (state) {
        if (state->font) DeleteObject(state->font);
        delete state;
        SetWindowLongPtrW(window, GWLP_USERDATA, 0);
      }
      break;
  }
  return DefWindowProcW(window, message, wParam, lParam);
}

HWND createMessageWindow(HWND parent, WindowSize size, const std::string& text, const std::string& url, double scale) {
  static const wchar_t* className = L"OtomancerWindowMessage";
  WNDCLASSEXW cls{sizeof cls};
  cls.lpfnWndProc = messageProc;
  HMODULE self = nullptr;  // this module's handle: the window class and its procedure are in it
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&messageProc), &self);
  cls.hInstance = self;
  cls.lpszClassName = className;
  cls.hCursor = LoadCursorW(nullptr, MAKEINTRESOURCEW(32649) /* IDC_HAND: the macro is the narrow-string one here */);
  if (!RegisterClassExW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) return nullptr;
  auto* state = new MessageState{widen(text), widen(url), nullptr, scale};
  state->font = CreateFontW(-static_cast<int>(14 * scale), 0, 0, 0, FW_NORMAL, FALSE, FALSE, FALSE, DEFAULT_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                            CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_DONTCARE, L"Segoe UI");
  HWND window = CreateWindowExW(0, className, state->text.c_str(), WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS, 0, 0, static_cast<int>(size.width),
                                static_cast<int>(size.height), parent, nullptr, cls.hInstance, nullptr);
  if (!window) {
    if (state->font) DeleteObject(state->font);
    delete state;
    return nullptr;
  }
  SetWindowLongPtrW(window, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(state));
  InvalidateRect(window, nullptr, TRUE);
  return window;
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

// choc's window passes the focus on to WebView2 whenever it is given it (WM_SETFOCUS). A Plugin host may do that itself: some give their
// child window the focus whenever they get it, which would put the focus back in the webview just after it was handed to the host. So while
// no text field wants the keyboard (the flag the property points to) the focus stays on choc's window, a window of the host's own process,
// whose keys reach the host's message loop. The property is removed before the window goes.
constexpr const wchar_t* kTypingProperty = L"OtomancerTyping";
WNDPROC g_chocProc = nullptr;  // the same for every choc webview window: one class
LRESULT CALLBACK viewProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  if (message == WM_SETFOCUS) {
    const bool* typing = static_cast<const bool*>(GetPropW(window, kTypingProperty));
    if (typing && !*typing) return 0;
  }
  return CallWindowProcW(g_chocProc, window, message, wParam, lParam);
}

class WebView2Window final : public WindowBackend {
 public:
  WebView2Window(std::function<bool()> runtimeInstalled, unsigned notReadyAfterMs) : runtimeInstalled_(std::move(runtimeInstalled)), notReadyAfterMs_(notReadyAfterMs) {}
  ~WebView2Window() override { detach(); }

  const char* api() const override { return CLAP_WINDOW_API_WIN32; }

  bool attach(const clap_window* window, WindowSize size) override {
    detach();
    if (!window || !window->win32 || !window->api || std::strcmp(window->api, CLAP_WINDOW_API_WIN32) != 0) {
      uiLog("webview2 attach refused: the host's window is %s", !window ? "null" : !window->api ? "of no api" : !window->win32 ? "a null handle" : "not a win32 window");
      return false;
    }
    const HWND parent = static_cast<HWND>(window->win32);
    uiLog("webview2 attach: size=%ux%u thread_apartment=%s %s", size.width, size.height, apartmentName(), windowText("parent", parent).c_str());
    if (!IsWindow(parent)) {
      uiLog("webview2 attach refused: the host's handle is not a window");
      return false;
    }
    keepThisModuleLoaded();  // the message window's procedure is in this module too
    parent_ = parent;
    size_ = parentSize_ = size;
    attachedAt_ = GetTickCount64();
    const bool installed = runtimeInstalled_();
    wchar_t overrideFolder[8] = {};
    uiLog("webview2 runtime check: installed=%d version=\"%s\" WEBVIEW2_BROWSER_EXECUTABLE_FOLDER=%s", installed ? 1 : 0, webview2RuntimeVersion().c_str(),
          GetEnvironmentVariableW(L"WEBVIEW2_BROWSER_EXECUTABLE_FOLDER", overrideFolder, 8) != 0 ? "set" : "not set");
    if (!installed) return showMessage(WebView2Problem::NotInstalled);  // the Plugin plays on, and the window says what to install

    choc::ui::WebView::Options options;
    options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
      const std::string clean = path.substr(0, path.find_first_of("?#"));
      const UiAsset* asset = uiAsset(clean.c_str());
      static std::atomic<int> logged{0};
      if (logged.fetch_add(1) < 40 || !asset) uiLog("webview2 resource requested path=%s -> %s", clean.substr(0, 120).c_str(), asset ? "found" : "not found");
      if (!asset) return std::nullopt;
      return choc::ui::WebView::Options::Resource(std::string_view(reinterpret_cast<const char*>(asset->data), asset->size), asset->mime);
    };
    // The page never leaves the app: a link out opens in the browser (https only), and nothing else is followed, so the window can never
    // be navigated away from the page that holds the player's work.
    options.shouldAllowRequest = [this](const choc::ui::WebView::Options::Request& request) {
      const bool fromThePlayer = request.type == choc::ui::WebView::Options::Request::Type::newWindow || request.isMainFrame;
      static std::atomic<int> logged{0};
      if (logged.fetch_add(1) < 10) uiLog("webview2 request refused: %s main_frame=%d to=%s", fromThePlayer ? "from the player" : "sub-request", request.isMainFrame ? 1 : 0, originOf(request.uri).c_str());
      if (fromThePlayer && request.uri.rfind("https://", 0) == 0 && links_.size() < 4) links_.push_back(request.uri);
      return false;
    };
    // `bind` needs the webview ready (choc's WebView2 is made asynchronously), and the page has to find the binding when it starts: the
    // page is loaded again once the bindings exist, so that the first document has them whatever the order of the two was.
    options.webviewIsReady = [this](choc::ui::WebView& v) {
      uiLog("webview2 webviewIsReady: %llu ms after attach, apartment=%s, view_ %s, %s", static_cast<unsigned long long>(GetTickCount64() - attachedAt_), apartmentName(),
            view_ ? "set" : "not yet set", windowText("child", hwnd_).c_str());
      v.bind("otomancerSend", [this](const choc::value::ValueView& args) -> choc::value::Value {
        if (args.size() == 1 && args[0].isString()) {
          const std::string_view line = args[0].getString();
          if (!firstMessageLogged_) {  // that it came and its size; what the page says is never logged
            firstMessageLogged_ = true;
            uiLog("webview2 first message from the page: %zu bytes, %s", line.size(), !line.empty() && line.front() == '{' ? "accepted" : "dropped (not an object)");
          }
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
      v.bind("otomancerKeyboardRelease", [this](const choc::value::ValueView&) -> choc::value::Value {
        typing_ = false;
        giveFocusBack();
        return {};
      });
      v.addInitScript(kNoBrowserChrome);
      v.navigate({});
      ready_ = true;
    };

    const std::filesystem::path folder = userDataFolder();
    {
      ScopedEnvironment dataFolder(L"WEBVIEW2_USER_DATA_FOLDER", folder.empty() ? std::wstring() : (folder / "WebView2").wstring());
      std::error_code ignored;
      uiLog("webview2 user data folder: %s (WEBVIEW2_USER_DATA_FOLDER %s for this call; the folder %s)", folder.empty() ? "(none: no APPDATA)" : narrow((folder / "WebView2").c_str()).c_str(),
            dataFolder.set() ? "set by the Plugin" : "already set by the host or the player, theirs stands",
            !folder.empty() && std::filesystem::exists(folder / "WebView2", ignored) ? "exists" : "does not exist yet");
      SetLastError(0);
      view_ = std::make_unique<choc::ui::WebView>(options);
      uiLog("webview2 creation: choc WebView made, last_error=%lu (choc reports no HRESULT of the environment or the controller)", static_cast<unsigned long>(GetLastError()));
    }
    uiLog("webview2 loadedOK=%d apartment_after=%s", view_->loadedOK() ? 1 : 0, apartmentName());
    if (!view_->loadedOK()) return showMessage(WebView2Problem::DidNotStart);
    hwnd_ = static_cast<HWND>(view_->getViewHandle());
    uiLog("webview2 %s", windowText("child before parenting", hwnd_).c_str());
    if (!hwnd_) return showMessage(WebView2Problem::DidNotStart);
    {
      const WNDPROC current = reinterpret_cast<WNDPROC>(GetWindowLongPtrW(hwnd_, GWLP_WNDPROC));
      if (current != viewProc) {
        g_chocProc = current;
        SetPropW(hwnd_, kTypingProperty, &typing_);
        SetWindowLongPtrW(hwnd_, GWLP_WNDPROC, reinterpret_cast<LONG_PTR>(viewProc));
      }
    }
    LONG_PTR style = GetWindowLongPtrW(hwnd_, GWL_STYLE);
    style = (style & ~static_cast<LONG_PTR>(WS_POPUP)) | WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN;
    SetWindowLongPtrW(hwnd_, GWL_STYLE, style);
    SetParent(hwnd_, parent_);
    SetWindowPos(hwnd_, nullptr, 0, 0, static_cast<int>(size.width), static_cast<int>(size.height), SWP_NOZORDER | SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    parentSize_ = clientSizeOfParent().value_or(size);
    uiLog("webview2 attached (the page is made asynchronously: ready=%d): %s; %s", ready_ ? 1 : 0, windowText("child", hwnd_).c_str(), windowText("parent", parent_).c_str());
    return true;
  }

  double scale() const override {
    const double own = scaleOfWindow(parent_);
    return own > 0 ? own : scaleOfSystem();
  }

  void detach() override {
    // The view's window goes with it; its callbacks (which point here) go with the view.
    if (hwnd_ || view_) uiLog("webview2 detach: ready=%d %s", ready_ ? 1 : 0, windowText("child", hwnd_).c_str());
    if (hwnd_ && view_) RemovePropW(hwnd_, kTypingProperty);
    view_.reset();
    if (messageWindow_ && IsWindow(messageWindow_)) DestroyWindow(messageWindow_);
    messageWindow_ = nullptr;
    lastScale_ = 0;
    firstPumpLogged_ = notReadyLogged_ = firstMessageLogged_ = false;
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
    if (!hwnd_) {
      uiLog("webview2 show: no window");
      return false;
    }
    ShowWindow(hwnd_, SW_SHOWNA);
    uiLog("webview2 show: %s", windowText("child", hwnd_).c_str());
    return true;
  }
  bool hide() override {
    if (!hwnd_) {
      uiLog("webview2 hide: no window");
      return false;
    }
    typing_ = false;
    giveFocusBack();
    ShowWindow(hwnd_, SW_HIDE);
    uiLog("webview2 hide: %s", windowText("child", hwnd_).c_str());
    return true;
  }
  bool setSize(WindowSize size) override {
    if (!hwnd_) {
      uiLog("webview2 set_size %ux%u: no window", size.width, size.height);
      return false;
    }
    size_ = size;
    uiLog("webview2 set_size %ux%u", size.width, size.height);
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
    if (!hwnd_) return WindowStatus::Unreachable;
    if (!firstPumpLogged_) {
      firstPumpLogged_ = true;
      uiLog("webview2 first pump: %llu ms after attach, ready=%d, %s; %s", static_cast<unsigned long long>(GetTickCount64() - attachedAt_), ready_ ? 1 : 0,
            windowText("child", hwnd_).c_str(), windowText("parent", parent_).c_str());
    }
    if (!notReadyLogged_ && view_ && !ready_ && GetTickCount64() - attachedAt_ > 3000) {
      notReadyLogged_ = true;
      uiLog("webview2 the page is not ready 3 s after attach (the message loop of this thread must deliver WebView2's callbacks): apartment=%s %s", apartmentName(),
            windowText("child", hwnd_).c_str());
    }
    std::vector<std::string> lines;
    lines.swap(fromPage_);  // first: what the page wrote before it went is still its last word
    queuedBytes_ = 0;
    for (const std::string& line : lines) events.fromPage(line);
    if (!hwnd_) return WindowStatus::Unreachable;  // the instance closed the window while it was told
    if (!IsWindow(hwnd_) || !IsWindow(parent_)) {
      uiLog("webview2 gone: child valid=%d parent valid=%d", IsWindow(hwnd_) ? 1 : 0, IsWindow(parent_) ? 1 : 0);
      return WindowStatus::Gone;
    }  // the host destroyed its window under us
    if (const double now = scaleOfWindow(parent_); now > 0 && now != lastScale_) {  // the first tick says it too: the system's scale was only a guess
      lastScale_ = now;
      events.scaled(now);
      if (!hwnd_) return WindowStatus::Unreachable;
    }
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
      if (n > 0 && MultiByteToWideChar(CP_UTF8, 0, link.c_str(), -1, wide.data(), n) > 0) openLink(wide);
    }
    links_.clear();
    // A page that has not started in time (a runtime that cannot start, or none that works) is not coming: the window says so, in place of
    // the blank it would be.
    const bool late = view_ && !ready_ && GetTickCount64() - attachedAt_ > notReadyAfterMs_;
    if (late || unreachable_) showMessage(WebView2Problem::DidNotStart);
    return WindowStatus::Open;
  }

 private:
  // Replaces the page, if there is one, with the message: the window is still the host's child, of the size it had, and says what to do.
  bool showMessage(WebView2Problem problem) {
    uiLog("webview2 failure message shown: %s (ready=%d, %llu ms after attach)", problem == WebView2Problem::NotInstalled ? "the runtime is not installed" : "the runtime did not start",
          ready_ ? 1 : 0, static_cast<unsigned long long>(GetTickCount64() - attachedAt_));
    const bool hadFocus = view_ && focusIsInView();  // destroying the window the focus is in leaves it nowhere
    if (hwnd_ && view_) RemovePropW(hwnd_, kTypingProperty);
    view_.reset();
    ready_ = false;
    typing_ = false;
    unreachable_ = false;
    out_.clear();
    outBytes_ = 0;
    fromPage_.clear();
    queuedBytes_ = 0;
    const std::string text = webview2Message(problem, problem == WebView2Problem::DidNotStart ? webview2RuntimeVersion() : std::string());
    const double now = scaleOfWindow(parent_);
    messageWindow_ = createMessageWindow(parent_, size_, text, webview2DownloadUrl(), now > 0 ? now : scaleOfSystem());
    uiLog("webview2 message window: %s", messageWindow_ ? windowText("message", messageWindow_).c_str() : "could not be made");
    if (!messageWindow_) {
      hwnd_ = nullptr;
      parent_ = nullptr;
      return false;
    }
    hwnd_ = messageWindow_;
    parentSize_ = clientSizeOfParent().value_or(size_);
    if (hadFocus && parent_ && IsWindow(parent_)) SetFocus(parent_);
    return true;
  }

  std::optional<WindowSize> clientSizeOfParent() const {
    RECT r{};
    if (!parent_ || !GetClientRect(parent_, &r) || r.right <= r.left || r.bottom <= r.top) return std::nullopt;  // minimised or hidden: no size
    return WindowSize{static_cast<uint32_t>(r.right - r.left), static_cast<uint32_t>(r.bottom - r.top)};
  }

  // The page wants the computer keyboard (a text field has focus). The page asks again on each click in the field (the host may have taken the
  // keyboard back), and `typing_` makes that a no-op while the field has it: the focus is given to the webview once for a field, and not
  // at all when it is already inside WebView2's own windows.
  void typing(bool wanted) {
    if (!wanted) {
      typing_ = false;
      giveFocusBack();
      return;
    }
    if (typing_ || !hwnd_) return;
    typing_ = true;  // first: choc's window takes the focus on only while this is set (viewProc)
    const HWND focus = GetFocus();
    if (focus && focus != hwnd_ && IsChild(hwnd_, focus)) return;
    if (focus == hwnd_ && parent_) SetFocus(parent_);  // it is on choc's window already: setting it again would send nothing
    SetFocus(hwnd_);  // choc passes the focus on to WebView2
  }

  // The webview's own windows belong to WebView2's process, and a key typed in them never reaches the Plugin host's message loop: so the
  // DAW would not get the space bar. While no text field wants the keyboard the focus is therefore the host's window's. Only when the
  // focus is in the webview now: a text field that lost it because the player clicked a control of the host must not take it back from there.
  void giveFocusBack() {
    if (!view_ || !hwnd_ || !parent_ || !IsWindow(parent_)) return;
    if (focusIsInView()) SetFocus(parent_);
  }
  bool focusIsInView() const {
    GUITHREADINFO info{sizeof info};
    const HWND focus = GetGUIThreadInfo(0, &info) ? info.hwndFocus : GetFocus();  // 0: the foreground thread, whichever process it is in
    return focus && hwnd_ && (focus == hwnd_ || IsChild(hwnd_, focus));
  }

  std::function<bool()> runtimeInstalled_;
  unsigned notReadyAfterMs_;
  ULONGLONG attachedAt_ = 0;
  HWND messageWindow_ = nullptr;  // the window that stands in for the page, when there is one
  double lastScale_ = 0;          // the parent's display scale as last reported by `pump` (0: not yet)
  std::vector<std::string> links_;  // https links the page asked to open, opened by `pump` (not inside the webview's own handler)
  std::unique_ptr<choc::ui::WebView> view_;
  HWND hwnd_ = nullptr;
  HWND parent_ = nullptr;
  WindowSize size_{0, 0};        // the webview's size
  WindowSize parentSize_{0, 0};  // the host's window as last seen
  bool ready_ = false;
  bool firstPumpLogged_ = false, notReadyLogged_ = false, firstMessageLogged_ = false;  // the log says each once per window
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
