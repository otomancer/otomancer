// The webview of the spike (Windows only): a choc WebView2 view that is put inside a host window, with the page's bindings. The plugin
// uses it directly (process model "in-process") and the helper executable uses it in its own process (model "helper").
#pragma once
#include <string>

struct HWND__;
using SpikeHwnd = HWND__*;

namespace wv2spike {

// Appends a line to %TEMP%\otomancer-wv2spike.log (every process of the spike writes there).
void spikeLog(const std::string& line);

class SpikeView {
 public:
  SpikeView(std::string model, int instance);
  ~SpikeView();
  SpikeView(const SpikeView&) = delete;
  SpikeView& operator=(const SpikeView&) = delete;

  // Makes the view a child of the host's window, at 0,0 and this size.
  void attach(SpikeHwnd parent, int width, int height);
  void resize(int width, int height);
  void setVisible(bool visible);

 private:
  struct Impl;
  Impl* impl_;
};

}  // namespace wv2spike
