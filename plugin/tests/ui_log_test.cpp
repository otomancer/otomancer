// The Plugin's diagnostic log of the window (ui.log, docs/plugin-window.md, Diagnostic log): the file's lines and bound, that it never fails
// the Plugin, and what the CLAP entry points write into it, through a test host. The log is the test's own file: never the player's.
#include <clap/clap.h>

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "check.h"
#include "test_host.h"
#include "ui_log.h"

#if defined(_WIN32)
#include <process.h>
static int processId() { return _getpid(); }
#else
#include <unistd.h>
static int processId() { return static_cast<int>(getpid()); }
#endif

namespace fs = std::filesystem;
using namespace otomancer;

namespace {

const fs::path kDir = fs::temp_directory_path() / ("otomancer_ui_log_test_" + std::to_string(processId()));

std::string slurp(const fs::path& file) {
  std::ifstream in(file, std::ios::binary);
  std::stringstream s;
  s << in.rdbuf();
  return s.str();
}

bool has(const std::string& text, const std::string& part) { return text.find(part) != std::string::npos; }

}  // namespace

static void testALineHasTimeProcessExecutableThreadAndTheMessage() {
  const fs::path file = kDir / "a" / "ui.log";  // the folder is made
  uiLogUseFile(file);
  uiLog("hello %d", 7);
  uiLog("second\nline with a break");
  const std::string text = slurp(file);
  // 2026-01-02T03:04:05.678Z pid=123 exe=name tid=456 hello 7
  CHECK(text.size() > 24 && text[4] == '-' && text[7] == '-' && text[10] == 'T' && text[13] == ':' && text[16] == ':' && text[19] == '.' && text[23] == 'Z');
  CHECK(has(text, " pid=" + std::to_string(processId()) + " "));
  CHECK(has(text, " exe="));
  CHECK(has(text, " tid="));
  CHECK(has(text, " hello 7\n"));
  CHECK(has(text, " second line with a break\n"));  // one event, one line
  size_t lines = 0;
  for (char c : text) lines += c == '\n';
  CHECK(lines == 2);
}

static void testWithoutAFileNothingIsWrittenAndNothingFails() {
  uiLogUseFile(fs::path());
#if !defined(_WIN32)
  CHECK(uiLogFile().empty());  // only Windows has a default file
#endif
  uiLog("goes nowhere %s", "x");
}

static void testTheFileStaysBounded() {
  const fs::path file = kDir / "b" / "ui.log";
  uiLogUseFile(file);
  const std::string filler(1000, 'x');
  for (int i = 0; i < 1500; ++i) uiLog("%d %s", i, filler.c_str());  // about 1.5 MB
  const std::string text = slurp(file);
  CHECK(text.size() <= kUiLogMaxBytes + 4096);
  CHECK(has(text, "log truncated"));
  CHECK(has(text, "1499 xxx"));  // the newest is kept
  CHECK(!has(text, " 0 xxx"));   // the oldest is not
}

static void testALogThatCannotBeWrittenNeverFails() {
  const fs::path blocker = kDir / "c" / "file";
  fs::create_directories(blocker.parent_path());
  std::ofstream(blocker) << "not a folder";
  uiLogUseFile(blocker / "ui.log");  // a folder under a file
  uiLog("still fine");
  uiLog("%s", static_cast<const char*>(nullptr) ? "x" : "y");
}

static void testTheCallsOfTheHostAreLogged() {
  const fs::path file = kDir / "d" / "ui.log";
  uiLogUseFile(file);
  bool hasWindow = false;  // macOS has none yet: the Plugin offers no gui extension there, and nothing of the window is logged
  {
    testhost::Host host;
    CHECK(host.ok());
    const clap_plugin* p = host.plugin();
    p->get_extension(p, "clap.not-an-extension");
    const auto* gui = static_cast<const clap_plugin_gui*>(p->get_extension(p, CLAP_EXT_GUI));
    hasWindow = gui != nullptr;
    if (gui) {
      const char* api = nullptr;
      bool floating = true;
      gui->get_preferred_api(p, &api, &floating);
      gui->is_api_supported(p, "win32", false);
      gui->is_api_supported(p, api ? api : "x11", true);
      gui->create(p, api ? api : "x11", false);
      uint32_t w = 0, h = 0;
      gui->get_size(p, &w, &h);
      gui->can_resize(p);
      clap_gui_resize_hints_t hints{};
      gui->get_resize_hints(p, &hints);
      uint32_t aw = 10, ah = 10;
      gui->adjust_size(p, &aw, &ah);
      gui->set_scale(p, 1.5);
      gui->set_size(p, 1000, 700);
      gui->set_transient(p, nullptr);
      gui->set_parent(p, nullptr);
      gui->show(p);
      gui->hide(p);
      gui->destroy(p);
    }
  }
  const std::string text = slurp(file);
  CHECK(has(text, "entry init"));
  CHECK(has(text, "plugin created id=app.otomancer.otomancer host=\"test host\" version=0 vendor=test"));
  CHECK(has(text, "get_extension id=clap.not-an-extension offered=no"));
  CHECK(has(text, hasWindow ? "get_extension id=clap.gui offered=yes" : "get_extension id=clap.gui offered=no"));
  if (!hasWindow) return;
  CHECK(has(text, "host get_extension id=clap.timer-support offered=yes"));
  CHECK(has(text, "host get_extension id=clap.gui offered=no"));
  for (const char* call : {"gui.get_preferred_api", "gui.is_api_supported api=win32 floating=0", "floating=1", "gui.create", "gui.get_size", "gui.can_resize",
                           "gui.get_resize_hints", "gui.adjust_size in=10x10", "gui.set_scale scale=1.5 -> 0", "gui.set_size 1000x700", "gui.set_transient",
                           "gui.set_parent window=null -> 0", "gui.show -> 0", "gui.hide -> 0", "gui.destroy"})
    CHECK(has(text, call));
#if !defined(_WIN32)
  CHECK(has(text, "gui.create api=x11 floating=0 -> 1"));
#endif
}

int main() {
  testALineHasTimeProcessExecutableThreadAndTheMessage();
  testWithoutAFileNothingIsWrittenAndNothingFails();
  testTheFileStaysBounded();
  testALogThatCannotBeWrittenNeverFails();
  uiLogUseFile(fs::path());
  testTheCallsOfTheHostAreLogged();
  uiLogUseFile(fs::path());
  std::error_code ignored;
  fs::remove_all(kDir, ignored);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ui log tests passed");
  return 0;
}
