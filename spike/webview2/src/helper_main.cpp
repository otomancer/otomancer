// Process model "helper": the webview lives in this process, and its window is a child of the host's window (SetParent across
// processes, as GtkPlug did on Linux). The plugin writes lines to stdin (protocol.h); when stdin closes (the plugin is gone, or the
// host died) this process ends by itself.
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>

#include <cstdlib>
#include <cwchar>
#include <string>

#include "protocol.h"
#include "spike_view.h"

namespace {
constexpr UINT kCommand = WM_APP + 1;
DWORD g_mainThread = 0;

DWORD WINAPI readCommands(LPVOID) {
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  std::string pending;
  char buf[256];
  DWORD got = 0;
  while (ReadFile(in, buf, sizeof buf, &got, nullptr) && got > 0) {
    pending.append(buf, got);
    for (size_t nl; (nl = pending.find('\n')) != std::string::npos;) {
      const std::string line = pending.substr(0, nl + 1);
      pending.erase(0, nl + 1);
      if (const auto c = wv2spike::parseCommand(line))
        PostThreadMessageW(g_mainThread, kCommand, static_cast<WPARAM>(c->kind), MAKELPARAM(c->width, c->height));
    }
  }
  PostThreadMessageW(g_mainThread, kCommand, wv2spike::Command::Quit, 0);  // the plugin closed the pipe
  return 0;
}
}  // namespace

int WINAPI wWinMain(HINSTANCE, HINSTANCE, PWSTR, int) {
  int argc = 0;
  wchar_t** argv = CommandLineToArgvW(GetCommandLineW(), &argc);
  HWND parent = nullptr;
  int instance = 0, width = 640, height = 480;
  for (int i = 1; i + 1 < argc; ++i) {
    if (!wcscmp(argv[i], L"--parent")) parent = reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[i + 1], nullptr, 10)));
    if (!wcscmp(argv[i], L"--instance")) instance = _wtoi(argv[i + 1]);
    if (!wcscmp(argv[i], L"--width")) width = _wtoi(argv[i + 1]);
    if (!wcscmp(argv[i], L"--height")) height = _wtoi(argv[i + 1]);
  }
  if (!IsWindow(parent)) { wv2spike::spikeLog("helper: no valid --parent window"); return 2; }

  // A child window and its parent must share a DPI awareness, or SetParent refuses: take the host window's.
  if (auto fn = reinterpret_cast<DPI_AWARENESS_CONTEXT(WINAPI*)(HWND)>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "GetWindowDpiAwarenessContext")))
    if (auto set = reinterpret_cast<DPI_AWARENESS_CONTEXT(WINAPI*)(DPI_AWARENESS_CONTEXT)>(GetProcAddress(GetModuleHandleW(L"user32.dll"), "SetThreadDpiAwarenessContext")))
      set(fn(parent));

  g_mainThread = GetCurrentThreadId();
  MSG msg;
  PeekMessageW(&msg, nullptr, WM_USER, WM_USER, PM_NOREMOVE);  // creates this thread's queue before the reader posts to it
  wv2spike::spikeLog("helper started, parent " + std::to_string(reinterpret_cast<uintptr_t>(parent)));
  {
    wv2spike::SpikeView view("helper process", instance);
    view.attach(parent, width, height);
    CloseHandle(CreateThread(nullptr, 0, readCommands, nullptr, 0, nullptr));
    SetTimer(nullptr, 1, 1000, nullptr);
    while (GetMessageW(&msg, nullptr, 0, 0) > 0) {
      if (!msg.hwnd && msg.message == kCommand) {
        switch (msg.wParam) {
          case wv2spike::Command::Size: view.resize(LOWORD(msg.lParam), HIWORD(msg.lParam)); break;
          case wv2spike::Command::Show: view.setVisible(true); break;
          case wv2spike::Command::Hide: view.setVisible(false); break;
          case wv2spike::Command::Quit: PostQuitMessage(0); break;
        }
        continue;
      }
      if (!msg.hwnd && msg.message == WM_TIMER) {
        if (!IsWindow(parent)) PostQuitMessage(0);  // the host's window is gone
        continue;
      }
      TranslateMessage(&msg);
      DispatchMessageW(&msg);
    }
    wv2spike::spikeLog("helper: the message loop ended, destroying the view");
  }
  wv2spike::spikeLog("helper: the view is destroyed, leaving");
  wv2spike::spikeLog("helper ends");
  return 0;
}
