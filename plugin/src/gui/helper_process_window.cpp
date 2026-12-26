#include "helper_process_window.h"

#include <cstdio>

#include "window_backend.h"

namespace otomancer {

namespace {

class HelperProcessWindow final : public WindowBackend {
 public:
  ~HelperProcessWindow() override { detach(); }

  const char* api() const override { return CLAP_WINDOW_API_X11; }

  bool attach(const clap_window* window, WindowSize size) override {
    char xid[32];
    std::snprintf(xid, sizeof xid, "0x%lx", static_cast<unsigned long>(window->x11));
    return channel_.start(helperPath(), {xid, std::to_string(size.width), std::to_string(size.height)});
  }

  void detach() override { channel_.stop(); }

  bool show() override { return channel_.command("show\n"); }
  bool hide() override { return channel_.command("hide\n"); }
  bool setSize(WindowSize size) override {
    char text[48];
    std::snprintf(text, sizeof text, "size %u %u\n", size.width, size.height);
    return channel_.command(text);
  }

  void toPage(std::string_view line) override { channel_.append(line); }
  void flush() override { channel_.flush(); }

  WindowStatus pump(WindowEvents& events) override {
    return channel_.pump([&events](std::string_view line) { fromHelper(events, line); });
  }

 private:
  // A line that starts with `{` is the page's, for the instance. "size W H" is the helper's own: the window the Plugin host
  // made changed size.
  static void fromHelper(WindowEvents& events, std::string_view line) {
    if (!line.empty() && line.front() == '{') {
      events.fromPage(line);
      return;
    }
    unsigned w = 0, h = 0;
    if (std::sscanf(std::string(line).c_str(), "size %u %u", &w, &h) == 2) events.resized({w, h});
  }

  HelperChannel channel_;
};

}  // namespace

std::unique_ptr<WindowBackend> makeWindowBackend() { return std::make_unique<HelperProcessWindow>(); }
bool windowAvailable() { return true; }

}  // namespace otomancer
