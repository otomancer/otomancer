// Linux's WindowBackend (helper_process_window.cpp) against stand-in helpers: small shell scripts named by OTOMANCER_UI_HELPER, so that
// no GTK, no webview and no display are needed. What the helper does at its end, and what the Plugin does when the channel breaks.
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <thread>

#include "check.h"
#include "window_backend.h"

using namespace otomancer;

namespace {

const std::filesystem::path kDir = std::filesystem::temp_directory_path() / ("otomancer_helper_process_test_" + std::to_string(getpid()));

// A helper made of `body`; the backend starts it as it starts the real one.
void useHelper(const std::string& body) {
  std::filesystem::create_directories(kDir);
  const std::filesystem::path file = kDir / "helper.sh";
  {
    std::ofstream out(file);
    out << "#!/bin/sh\n" << body << "\n";
  }
  chmod(file.c_str(), 0755);
  setenv("OTOMANCER_UI_HELPER", file.c_str(), 1);
}

struct Events : WindowEvents {
  std::vector<std::string> lines;
  std::vector<WindowSize> sizes;
  void fromPage(std::string_view line) override { lines.emplace_back(line); }
  void resized(WindowSize size) override { sizes.push_back(size); }
};

void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

// Pumps until the status is not `Open` or about two seconds pass.
WindowStatus pumpUntilNotOpen(WindowBackend& backend, Events& events) {
  WindowStatus status = WindowStatus::Open;
  for (int i = 0; i < 200 && status == WindowStatus::Open; ++i) {
    status = backend.pump(events);
    if (status == WindowStatus::Open) sleepMs(10);
  }
  return status;
}

clap_window parent() {
  clap_window w{};
  w.api = CLAP_WINDOW_API_X11;
  w.x11 = 0x1234;
  return w;
}

}  // namespace

// A size the helper wrote just before it ended is still the window's last size, whichever the Plugin notices first.
static void testALastSizeBeforeTheHelperDiesIsNotLost() {
  useHelper("printf '{\"t\":\"hello\"}\\nsize 900 700\\n'");  // writes, and ends
  auto backend = makeWindowBackend();
  const clap_window w = parent();
  CHECK(backend->attach(&w, kDefaultWindowSize));
  sleepMs(300);  // the helper is gone before the first tick
  Events events;
  const WindowStatus status = pumpUntilNotOpen(*backend, events);
  CHECK(status == WindowStatus::Gone);
  CHECK(events.sizes.size() == 1 && events.sizes[0].width == 900 && events.sizes[0].height == 700);
  CHECK(events.lines.size() == 1);
  backend->detach();
}

// A channel that broke while the helper lives is not "gone": the window is dealt with at the end, as it always was.
static void testABrokenChannelWithALiveHelperIsNotGone() {
  useHelper("exec 0<&- 1>&-\nexec sleep 30");  // closes its end of the channel and stays
  auto backend = makeWindowBackend();
  const clap_window w = parent();
  CHECK(backend->attach(&w, kDefaultWindowSize));
  Events events;
  WindowStatus status = WindowStatus::Open;
  for (int i = 0; i < 100; ++i) {  // the end of input is seen at one tick, and every later tick finds nothing to reach
    status = backend->pump(events);
    if (status == WindowStatus::Unreachable) break;
    sleepMs(10);
  }
  CHECK(status == WindowStatus::Unreachable);
  CHECK(backend->pump(events) == WindowStatus::Unreachable);
  CHECK(!backend->hide());
  backend->detach();  // the helper is still there: it is stopped
}

// Lines for the page go out, and the limit on what the helper has not read is checked once per tick, in `flush`.
static void testTooMuchUnreadOutputClosesTheChannelAtTheEndOfTheTickNotBefore() {
  useHelper("exec sleep 30");  // never reads
  auto backend = makeWindowBackend();
  const clap_window w = parent();
  CHECK(backend->attach(&w, kDefaultWindowSize));
  backend->toPage(std::string(65u << 20, 'x'));
  CHECK(backend->hide());  // still connected: nothing has judged the backlog yet
  backend->flush();
  CHECK(!backend->hide());  // the helper stopped reading: the channel is closed
  Events events;
  CHECK(backend->pump(events) == WindowStatus::Unreachable);
  backend->detach();
}

int main() {
  testALastSizeBeforeTheHelperDiesIsNotLost();
  testABrokenChannelWithALiveHelperIsNotGone();
  testTooMuchUnreadOutputClosesTheChannelAtTheEndOfTheTickNotBefore();
  std::filesystem::remove_all(kDir);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("helper process window tests passed");
  return 0;
}
