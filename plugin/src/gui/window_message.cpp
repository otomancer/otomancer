#include "window_message.h"

namespace otomancer {

const char* webview2DownloadUrl() { return "https://developer.microsoft.com/microsoft-edge/webview2"; }

std::string webview2Message(WebView2Problem problem, const std::string& runtimeVersion) {
  const std::string url = webview2DownloadUrl();
  if (problem == WebView2Problem::NotInstalled)
    return "Otomancer is playing, but its window needs the Microsoft Edge WebView2 Runtime, which is not installed on this computer.\n\n"
           "Install the Evergreen Runtime from\n" +
           url +
           "\nthen close and reopen this window.\n\n"
           "Click here to open that page.";
  return "Otomancer is playing, but its window did not start.\n\n"
         "The Microsoft Edge WebView2 Runtime" +
         (runtimeVersion.empty() ? std::string() : " (version " + runtimeVersion + ")") +
         " is installed but could not run the window. Repair or reinstall the Evergreen Runtime from\n" + url +
         "\nthen close and reopen this window.\n\n"
         "Click here to open that page.";
}

}  // namespace otomancer
