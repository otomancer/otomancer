// The window's log (ui_log.h), which is what the owner sends back when a macOS window misbehaves in a Plugin host: where it is written,
// that it stays small, that it never holds anything the page said, and that a test can send it elsewhere.
#include <unistd.h>

#include <algorithm>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "check.h"
#include "ui_log.h"

namespace fs = std::filesystem;

static std::string read(const fs::path& p) {
  std::ifstream in(p);
  std::stringstream s;
  s << in.rdbuf();
  return s.str();
}

int main() {
  const fs::path dir = fs::temp_directory_path() / ("otomancer_ui_log_test_" + std::to_string(getpid()));
  setenv("OTOMANCER_LOG_DIR", dir.c_str(), 1);

  // A line carries the process id and the part that wrote it, one line each, and text with a newline in it is still one line.
  otomancer::uiLog("plugin", "attached\nsecond line of the same note");
  std::string text = read(dir / "ui.log");
  CHECK(text.find("plugin attached second line of the same note\n") != std::string::npos);
  CHECK(text.find("pid " + std::to_string(getpid())) != std::string::npos);
  CHECK(std::count(text.begin(), text.end(), '\n') == 1);

  // A line is cut at a length, so that a message of the page never fills the file.
  otomancer::uiLog("plugin", std::string(10000, 'x'));
  text = read(dir / "ui.log");
  CHECK(text.size() < 1500);

  // The file stays bounded: past its limit it is moved aside (one old file is kept), and the newest lines are in the new one.
  for (int i = 0; i < 3000; ++i) otomancer::uiLog("plugin", std::string(300, 'y') + std::to_string(i));
  CHECK(fs::exists(dir / "ui.log.1"));
  CHECK(fs::file_size(dir / "ui.log") <= otomancer::kUiLogLimit + 1000);
  CHECK(read(dir / "ui.log").find("2999") != std::string::npos);

  // The helper's standard error goes to a file of its own, which is emptied when it has grown past a limit; and where there is no folder to
  // write to there is no such file (the helper then starts with its error output going nowhere, and still starts).
  const std::string err = otomancer::uiHelperErrorFile();
  CHECK(err == (dir / "ui-helper.err").string());
  { std::ofstream(err) << std::string(otomancer::kUiErrorLimit + 10, 'e'); }
  CHECK(otomancer::uiHelperErrorFile() == err && fs::file_size(err) == 0);
  { std::ofstream(err) << "kept"; }
  CHECK(otomancer::uiHelperErrorFile() == err && fs::file_size(err) == 4);

  // Without a folder to write to, nothing fails.
  setenv("OTOMANCER_LOG_DIR", "/nonexistent-root-folder/x/y", 1);
  otomancer::uiLog("plugin", "nowhere");
  CHECK(otomancer::uiHelperErrorFile().empty());
  fs::remove_all(dir);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ui log tests passed");
  return 0;
}
