// The Plugin's diagnostic log of the window (ui.log, docs/plugin-window.md, Diagnostic log): the file's lines and bound, that it never fails
// the Plugin, and what the CLAP entry points write into it, through a test host. The log is the test's own file: never the player's.
#include <clap/clap.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>

#include "check.h"
#include "test_host.h"
#include "ui_log.h"

#if defined(_WIN32)
#include <process.h>
static int processId() { return _getpid(); }
#else
#include <sys/wait.h>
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
  unsetenv("OTOMANCER_LOG_DIR");
#if defined(__APPLE__)
  setenv("HOME", (kDir / "home").c_str(), 1);  // never the developer's own
  CHECK(uiLogFile() == kDir / "home" / "Library" / "Logs" / "Otomancer" / "ui.log");  // where macOS programs write their logs
#else
  CHECK(uiLogFile().empty());  // only Windows and macOS have a default file
#endif
#endif
  uiLog("goes nowhere %s", "x");
}

#if !defined(_WIN32)
// The macOS window has two processes, the Plugin's (in the host) and its helper, and one log: the same mechanism, the same file, named by
// `$OTOMANCER_LOG_DIR` (the tests', and what the helper is started with), rotated and kept free of personal folders by the same rules.
static void testTheFolderNamedByTheEnvironmentHoldsTheOneLogOfBothPartsAndTheHelpersErrors() {
  const fs::path dir = kDir / "env";
  setenv("OTOMANCER_LOG_DIR", dir.c_str(), 1);
  uiLogUseFile(fs::path());
  CHECK(uiLogFile() == dir / "ui.log");
  uiLogText("plugin", "attached\nsecond line of the same note");
  uiLogText("helper", "started for host pid 7");
  const std::string text = slurp(dir / "ui.log");
  CHECK(has(text, " plugin attached second line of the same note\n"));
  CHECK(has(text, " helper started for host pid 7\n"));
  CHECK(has(text, "pid=" + std::to_string(processId())));
  uiLogText("plugin", std::string(5000, 'x'));  // cut, as every line is: a message never fills the file
  CHECK(slurp(dir / "ui.log").size() < text.size() + 2200);
  // The rotation is the one rule of the log, `ui.1.log`: there is no second kind of old file.
  for (int i = 0; i < 4000; ++i) uiLogText("helper", std::string(300, 'y') + std::to_string(i));
  CHECK(fs::exists(dir / "ui.1.log") && !fs::exists(dir / "ui.log.1"));
  CHECK(fs::file_size(dir / "ui.log") <= kUiLogMaxBytes + 3000);
  CHECK(has(slurp(dir / "ui.log"), "3999"));
  // The helper's standard error goes to a file of its own, emptied when it has grown past its limit.
  const std::string err = uiHelperErrorFile();
  CHECK(err == (dir / "ui-helper.err").string());
  { std::ofstream(err) << std::string(kUiErrorMaxBytes + 10, 'e'); }
  CHECK(uiHelperErrorFile() == err && fs::file_size(err) == 0);
  { std::ofstream(err) << "kept"; }
  CHECK(uiHelperErrorFile() == err && fs::file_size(err) == 4);
  // Where the folder cannot be written to, nothing fails and the helper is offered no file.
  const fs::path blocker = kDir / "env-blocker";
  fs::create_directories(kDir);
  { std::ofstream(blocker) << "a file, not a folder"; }
  setenv("OTOMANCER_LOG_DIR", (blocker / "x").c_str(), 1);
  uiLogText("plugin", "nowhere");
  CHECK(uiHelperErrorFile().empty());
  unsetenv("OTOMANCER_LOG_DIR");
}
#endif

static void testAFullFileIsRotatedToTheOlderOneAndNothingIsLostAtOnce() {
  const fs::path file = kDir / "b" / "ui.log";
  uiLogUseFile(file);
  const std::string filler(1000, 'x');
  for (int i = 0; i < 1500; ++i) uiLog("%d %s", i, filler.c_str());  // about 1.5 MB
  const fs::path older = kDir / "b" / "ui.1.log";
  const std::string text = slurp(file), before = slurp(older);
  CHECK(text.size() <= kUiLogMaxBytes + 4096 && before.size() <= kUiLogMaxBytes + 4096);  // each file is bounded: the two together are twice that at most
  CHECK(fs::exists(older));  // the lines that were there are the older file, not thrown away
  CHECK(has(text, "1499 xxx"));  // the newest is in the new one
  CHECK(has(before, " 0 xxx"));  // and the oldest is in the older
  CHECK(!has(text, " 0 xxx"));
  for (int i = 0; i < 1500; ++i) uiLog("%d %s", 2000 + i, filler.c_str());  // rotated again: the older one is replaced, not kept for ever
  CHECK(!has(slurp(older), " 0 xxx"));
  CHECK(fs::file_size(older) <= kUiLogMaxBytes + 4096 && fs::file_size(file) <= kUiLogMaxBytes + 4096);
}

static void testALongMessageIsCutOnACharacterBoundary() {
  const fs::path file = kDir / "u" / "ui.log";
  uiLogUseFile(file);
  std::string name;
  for (int i = 0; i < 1500; ++i) name += "\xC3\xA8";  // 3000 bytes of "e grave": longer than a line, and every byte of the cut is inside a pair or between two
  uiLog("%s", name.c_str());
  uiLog("%s%s", std::string(1996, 'a').c_str(), "\xE2\x82\xAC");  // a euro sign (3 bytes) that starts just inside the limit
  const std::string text = slurp(file);
  // Every byte is part of a complete UTF-8 sequence: no lead byte without its continuation, no continuation without its lead.
  size_t i = 0;
  bool valid = true;
  while (i < text.size()) {
    const unsigned char c = static_cast<unsigned char>(text[i]);
    const size_t n = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xE ? 3 : (c >> 3) == 0x1E ? 4 : 0;
    if (n == 0 || i + n > text.size()) { valid = false; break; }
    for (size_t k = 1; k < n; ++k) valid = valid && (static_cast<unsigned char>(text[i + k]) & 0xC0) == 0x80;
    i += n;
  }
  CHECK(valid);
  CHECK(has(text, "\xC3\xA8\xC3\xA8"));  // and the part before the cut is there
}

static void testAPersonalFolderIsNamedByItsVariableNotItsPath() {
  const fs::path file = kDir / "p" / "ui.log";
  uiLogUseFile(file);
  const std::string profile = (kDir / "Users" / "someone").string();
  const std::string appdata = profile + (fs::path::preferred_separator == '/' ? "/AppData/Roaming" : "\\AppData\\Roaming");
#if defined(_WIN32)
  _putenv_s("USERPROFILE", profile.c_str());
  _putenv_s("APPDATA", appdata.c_str());
#else
  setenv("USERPROFILE", profile.c_str(), 1);
  setenv("APPDATA", appdata.c_str(), 1);
#endif
  uiLog("data folder %s/Otomancer/WebView2 and module %s/Downloads/Otomancer.clap", appdata.c_str(), profile.c_str());
  const std::string text = slurp(file);
  CHECK(has(text, "data folder %APPDATA%/Otomancer/WebView2 and module %USERPROFILE%/Downloads/Otomancer.clap"));
  CHECK(!has(text, "someone"));
}

#if !defined(_WIN32)
// The executable is named in every line (macOS had "?"): the Plugin's own lines and the helper's are told apart by it.
static void testTheExecutableIsNamedInEveryLine() {
  const fs::path file = kDir / "exe" / "ui.log";
  uiLogUseFile(file);
  uiLog("who writes");
  const std::string text = slurp(file);
  CHECK(has(text, " exe="));
  CHECK(!has(text, "exe=?"));
}

// A macOS host in a sandbox has a HOME inside a container, and the person's own folder (/Users/<name>) is still in the paths of the system's
// answers: it is masked whatever HOME says.
static void testAHomeFolderOfTheSystemIsMaskedWhateverHomeSays() {
  const fs::path file = kDir / "home" / "ui.log";
  uiLogUseFile(file);
  setenv("HOME", (kDir / "Library" / "Containers" / "com.host" / "Data").c_str(), 1);
  uiLog("module /Users/alice/Library/Audio/Plug-Ins/CLAP/Otomancer.clap and /Users/bob.smith, then /Users/");
  const std::string text = slurp(file);
  CHECK(has(text, "module ~/Library/Audio/Plug-Ins/CLAP/Otomancer.clap and ~, then /Users/"));
  CHECK(!has(text, "alice") && !has(text, "bob"));
}

// The Plugin's process and its helper rotate the same file: a process that measured the file before the other renamed it must not rename the
// fresh one over the older file, which would lose the history the older file holds.
static void testProcessesRotatingTogetherNeverReplaceTheOlderFileWithAFreshOne() {
  const fs::path file = kDir / "race" / "ui.log";
  fs::create_directories(file.parent_path());
  { std::ofstream(file) << std::string(kUiLogMaxBytes - 100, 'o'); }  // nearly full: every process is about to rotate it
  pid_t children[4];
  for (pid_t& child : children) {
    child = fork();
    if (child == 0) {
      uiLogUseFile(file);
      for (int i = 0; i < 1500; ++i) uiLog("%s", std::string(600, 'r').c_str());
      _exit(0);
    }
  }
  for (pid_t child : children) {
    int status = 0;
    waitpid(child, &status, 0);
    CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0);
  }
  const fs::path older = file.parent_path() / "ui.1.log";
  std::error_code ec;
  CHECK(fs::exists(older));
  CHECK(fs::file_size(older, ec) > kUiLogMaxBytes / 2);  // a full file, not a fresh one renamed over it
  CHECK(fs::file_size(file, ec) <= kUiLogMaxBytes + 1000);
}
#endif

static void testALoggedOriginNeverHoldsWhatTheAddressCarries() {
  CHECK(uiLogOrigin("https://choc.localhost/index.html?key=sk-secret#frag") == "https://choc.localhost/");
  CHECK(uiLogOrigin("https://example.com") == "https://example.com");
  CHECK(uiLogOrigin("data:text/html;base64,SECRETSECRETSECRET") == "data:");
  CHECK(uiLogOrigin("mailto:someone@example.com?subject=secret") == "mailto:");
  CHECK(uiLogOrigin("blob:https://choc.localhost/5d1-77") == "blob:");
  CHECK(uiLogOrigin("javascript:alert('secret')") == "javascript:");
  CHECK(uiLogOrigin("no scheme at all, secret") == "(no scheme)");
  CHECK(uiLogOrigin("").empty() || uiLogOrigin("") == "(no scheme)");
  CHECK(uiLogOrigin("https://" + std::string(300, 'h') + "/x").size() <= 80);
}

static void testShorteningNeverCutsACharacterAndSaysItWasCut() {
  CHECK(uiLogShorten("short", 60) == "short");
  const std::string cut = uiLogShorten(std::string(100, 'a'), 60);
  CHECK(cut.size() <= 70 && has(cut, "..."));
  std::string e;
  for (int i = 0; i < 100; ++i) e += "\xC3\xA8";
  const std::string cutE = uiLogShorten(e, 61);  // 61 would end inside a pair
  CHECK(cutE.substr(0, cutE.find("...")).size() % 2 == 0);
}

static void testALineThatRepeatsDuringADragIsLoggedOnceWithTheCountOfTheOthers() {
  const fs::path file = kDir / "r" / "ui.log";
  uiLogUseFile(file);
  for (int i = 0; i < 200; ++i) uiLogLimited("drag", "gui.set_size %dx700", 1000 + i);  // a window edge dragged
  uiLogLimited("other", "another call goes on");
  std::string text = slurp(file);
  CHECK(has(text, "gui.set_size 1000x700"));
  CHECK(!has(text, "gui.set_size 1001x700"));  // the next ones in the same second are not written
  CHECK(has(text, "another call goes on"));
  std::this_thread::sleep_for(std::chrono::milliseconds(1100));
  uiLogLimited("drag", "gui.set_size 1500x700");
  text = slurp(file);
  CHECK(has(text, "gui.set_size 1500x700 (199 similar lines since the last one were not written)"));
}

static void testAHostsCallFromAnyThreadWritesNoFileAndIsKeptForTheNextLine() {
  const fs::path file = kDir / "t" / "ui.log";
  uiLogUseFile(file);
  std::thread audio([] { uiLogFromAnyThread("get_extension id=%s offered=%s", "clap.params", "yes"); });
  audio.join();
  CHECK(!fs::exists(file));  // no file was opened, and no lock taken: that is a call the audio thread may make
  uiLog("a line from the main thread");
  const std::string text = slurp(file);
  const size_t at = text.find("get_extension id=clap.params offered=yes");
  CHECK(at != std::string::npos);
  CHECK(at < text.find("a line from the main thread"));  // in the order it happened
  for (int i = 0; i < 1000; ++i) uiLogFromAnyThread("flood %d", i);  // a host that asks a thousand times: bounded, never blocks
  uiLog("after the flood");
  size_t floods = 0;
  const std::string all = slurp(file);
  for (size_t p = all.find("flood "); p != std::string::npos; p = all.find("flood ", p + 1)) ++floods;
  CHECK(floods > 0 && floods <= 1000);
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
  bool hasWindow = false;  // a platform without a window offers no gui extension, and nothing of the window is logged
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
#if defined(__APPLE__)
  CHECK(has(text, "gui.create api=cocoa floating=0 -> 1"));
#elif !defined(_WIN32)
  CHECK(has(text, "gui.create api=x11 floating=0 -> 1"));
#endif
}

int main() {
  testALineHasTimeProcessExecutableThreadAndTheMessage();
  testWithoutAFileNothingIsWrittenAndNothingFails();
#if !defined(_WIN32)
  testTheFolderNamedByTheEnvironmentHoldsTheOneLogOfBothPartsAndTheHelpersErrors();
#endif
  testAFullFileIsRotatedToTheOlderOneAndNothingIsLostAtOnce();
  testALongMessageIsCutOnACharacterBoundary();
  testAPersonalFolderIsNamedByItsVariableNotItsPath();
#if !defined(_WIN32)
  testTheExecutableIsNamedInEveryLine();
  testAHomeFolderOfTheSystemIsMaskedWhateverHomeSays();
  testProcessesRotatingTogetherNeverReplaceTheOlderFileWithAFreshOne();
#endif
  testALoggedOriginNeverHoldsWhatTheAddressCarries();
  testShorteningNeverCutsACharacterAndSaysItWasCut();
  testALineThatRepeatsDuringADragIsLoggedOnceWithTheCountOfTheOthers();
  testAHostsCallFromAnyThreadWritesNoFileAndIsKeptForTheNextLine();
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
