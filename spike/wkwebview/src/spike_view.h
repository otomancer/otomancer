// The webview of the spike (macOS only): a choc WKWebView with the page's bindings, the log and the Keychain test. The plugin uses it
// directly (process model "in-process", the view is a subview of the host's view) and the helper executable uses it in its own
// process (model "helper", the view is the content of a borderless panel).
#pragma once
#include <functional>
#include <memory>
#include <string>

namespace wkspike {

// Appends a line to ~/Library/Logs/Otomancer/wkspike.log (every process of the spike writes there).
void spikeLog(const std::string& line);
std::string logFilePath();

class SpikeView {
 public:
  SpikeView(std::string model, int instance);
  ~SpikeView();
  SpikeView(const SpikeView&) = delete;
  SpikeView& operator=(const SpikeView&) = delete;

  bool loadedOK() const;
  void* nsView() const;  // the WKWebView (an NSView*), or null

  // What the owner can pick on the page. "release": a click outside a text field gives the focus back to the host.
  std::string policy() const;  // "release", "forward" or "none"
  std::string target() const;  // "parent" or "root"
  // Set by whoever places the view; called from the page's bindings, on the main thread.
  std::function<void(bool wantPage)> onFocus;  // true: a text field wants the keys; false: the page gave the keys back
  std::function<void(bool down)> onSpace;      // "forward": the space bar, to be handed to the host
  std::function<std::string()> where;          // a short description of how the view is attached, for the page

 private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace wkspike
