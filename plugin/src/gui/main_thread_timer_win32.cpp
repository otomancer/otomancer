// Windows' MainThreadTimer: a `WM_TIMER` for a message-only window of this module's own, made on the thread that starts it. Whatever message
// loop that thread runs (the Plugin host's: the webview needs the same one) delivers the ticks, GetMessage, PeekMessage or a modal loop alike.
//
// Why a window and not `SetTimer(nullptr, ..., callback)`: `KillTimer` does not remove a `WM_TIMER` already queued, so a callback could still
// run after `stop` (and after the module is gone). A message for a destroyed window is thrown away, and a window whose `GWLP_USERDATA` was
// cleared first finds nobody to call.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>

#include <utility>

#include "main_thread_timer.h"
#include "ui_log.h"

namespace otomancer {

namespace {

constexpr wchar_t kClassName[] = L"OtomancerTimer";
constexpr UINT_PTR kTimerId = 1;

class Win32Timer;
LRESULT CALLBACK timerProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam);

HMODULE thisModule() {
  HMODULE self = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&timerProc), &self);
  return self;
}

// The window class and its procedure are in this module: while a timer window exists the module stays loaded (a host that unloaded the Plugin
// then would leave the system calling unmapped code). Pinned once, as the webview's window does (webview2_window.cpp).
void pinThisModule() {
  static bool done = false;
  if (done) return;
  HMODULE ignored = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&timerProc), &ignored);
  done = true;
}

class Win32Timer final : public MainThreadTimer {
 public:
  ~Win32Timer() override { stop(); }

  bool start(uint32_t periodMs, std::function<void()> tick) override {
    stop();
    pinThisModule();
    WNDCLASSEXW cls{sizeof cls};
    cls.lpfnWndProc = timerProc;
    cls.hInstance = thisModule();
    cls.lpszClassName = kClassName;
    if (!RegisterClassExW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) {
      uiLog("own timer: the window class could not be registered (error %lu)", GetLastError());
      return false;
    }
    window_ = CreateWindowExW(0, kClassName, L"", 0, 0, 0, 0, 0, HWND_MESSAGE, nullptr, cls.hInstance, nullptr);
    if (!window_) {
      uiLog("own timer: the message window could not be made (error %lu)", GetLastError());
      return false;
    }
    tick_ = std::move(tick);
    SetWindowLongPtrW(window_, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(this));
    if (!SetTimer(window_, kTimerId, periodMs, nullptr)) {
      uiLog("own timer: SetTimer failed (error %lu)", GetLastError());
      stop();
      return false;
    }
    uiLog("own timer: started period=%ums hwnd=%p", periodMs, static_cast<void*>(window_));
    return true;
  }

  void stop() override {
    if (!window_) return;
    HWND window = window_;
    window_ = nullptr;
    SetWindowLongPtrW(window, GWLP_USERDATA, 0);  // from here no message reaches `tick_`, whatever thread this is
    if (GetWindowThreadProcessId(window, nullptr) == GetCurrentThreadId())
      DestroyWindow(window);  // the timer dies with it; also fine from inside `fire`
    else
      PostMessageW(window, WM_CLOSE, 0, 0);  // the owning thread destroys it
    uiLog("own timer: stopped hwnd=%p", static_cast<void*>(window));
  }

  void fire(HWND window) {
    if (window != window_) return;
    const std::function<void()> tick = tick_;  // a copy: `tick` may stop this timer, or start another
    if (tick) tick();  // the tick may delete whatever owns this timer: nothing of `this` is touched after it
  }

 private:
  HWND window_ = nullptr;
  std::function<void()> tick_;
};

LRESULT CALLBACK timerProc(HWND window, UINT message, WPARAM wParam, LPARAM lParam) {
  if (message == WM_TIMER && wParam == kTimerId) {
    if (auto* timer = reinterpret_cast<Win32Timer*>(GetWindowLongPtrW(window, GWLP_USERDATA))) timer->fire(window);
    return 0;
  }
  return DefWindowProcW(window, message, wParam, lParam);
}

}  // namespace

std::unique_ptr<MainThreadTimer> makeMainThreadTimer() { return std::make_unique<Win32Timer>(); }

}  // namespace otomancer
