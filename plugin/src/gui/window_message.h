// What the Windows window says in place of the page when the page cannot be had (docs/plugin-window.md, Windows). Plain text, the same on
// every platform, so that it is tested wherever the tests run; only the Windows backend shows it.
#pragma once
#include <string>

namespace otomancer {

enum class WebView2Problem {
  NotInstalled,  // no WebView2 runtime on this computer
  DidNotStart,   // one is installed but the page never came up (it cannot start, or is damaged)
};

// Where the Evergreen runtime is had (Microsoft's own page).
const char* webview2DownloadUrl();
// English, as the Linux window's message is. `runtimeVersion` is the installed runtime's, or "" when it is not known.
std::string webview2Message(WebView2Problem problem, const std::string& runtimeVersion);

}  // namespace otomancer
