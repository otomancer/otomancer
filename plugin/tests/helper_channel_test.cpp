// The channel to a window's helper process (helper_channel.cpp), on Linux and macOS, against stand-in helpers: small shell scripts, so that
// no webview and no display are needed. What the helper's end does to the Plugin, what the Plugin does when the channel breaks, and what
// the helper is given (its arguments, and only its own descriptors).
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <string>
#include <thread>
#include <vector>

#include "check.h"
#include "helper_channel.h"

using namespace otomancer;

namespace {

const std::filesystem::path kDir = std::filesystem::temp_directory_path() / ("otomancer_helper_channel_test_" + std::to_string(getpid()));

// A helper made of `body`; its path.
std::string helper(const std::string& body) {
  std::filesystem::create_directories(kDir);
  const std::filesystem::path file = kDir / "helper.sh";
  {
    std::ofstream out(file);
    out << "#!/bin/sh\n" << body << "\n";
  }
  chmod(file.c_str(), 0755);
  return file.string();
}

void sleepMs(int ms) { std::this_thread::sleep_for(std::chrono::milliseconds(ms)); }

struct Lines {
  std::vector<std::string> all;
  std::function<void(std::string_view)> sink() {
    return [this](std::string_view line) { all.emplace_back(line); };
  }
};

WindowStatus pumpUntilNotOpen(HelperChannel& channel, Lines& lines) {
  WindowStatus status = WindowStatus::Open;
  for (int i = 0; i < 300 && status == WindowStatus::Open; ++i) {
    status = channel.pump(lines.sink());
    if (status == WindowStatus::Open) sleepMs(10);
  }
  return status;
}

}  // namespace

// What the helper wrote just before it ended is its last word, whichever the Plugin notices first.
static void testWhatTheHelperSaidBeforeItDiedIsNotLost() {
  HelperChannel channel;
  CHECK(channel.start(helper("printf 'one\\ntwo\\n'"), {}));
  sleepMs(300);  // the helper is gone before the first tick
  Lines lines;
  CHECK(pumpUntilNotOpen(channel, lines) == WindowStatus::Gone);
  CHECK(lines.all.size() == 2 && lines.all[0] == "one" && lines.all[1] == "two");
  channel.stop();
}

// A channel that broke while the helper lives is not "gone": the window is dealt with at the end.
static void testABrokenChannelWithALiveHelperIsUnreachableNotGone() {
  HelperChannel channel;
  CHECK(channel.start(helper("exec 0<&- 1>&-\nexec sleep 30"), {}));
  Lines lines;
  WindowStatus status = WindowStatus::Open;
  for (int i = 0; i < 100 && status != WindowStatus::Unreachable; ++i) {
    status = channel.pump(lines.sink());
    sleepMs(10);
  }
  CHECK(status == WindowStatus::Unreachable);
  CHECK(!channel.command("hide\n"));
  channel.stop();  // the helper is still there: it is stopped
}

// The limit on what the helper has not read is checked once per flush.
static void testTooMuchUnreadOutputClosesTheChannelAtFlush() {
  HelperChannel channel;
  CHECK(channel.start(helper("exec sleep 30"), {}));  // never reads
  channel.append(std::string(65u << 20, 'x'));
  CHECK(channel.command("hide\n"));  // still connected: nothing has judged the backlog yet
  channel.flush();
  CHECK(!channel.command("hide\n"));
  channel.stop();
}

// The arguments reach the helper, in order, and it has no descriptor but its own three (the Plugin host's are not for it).
static void testTheHelperGetsItsArgumentsAndOnlyItsOwnDescriptors() {
  const std::filesystem::path out = kDir / "seen.txt";
  std::filesystem::create_directories(kDir);
  const int leaked = open((kDir / "leak").c_str(), O_WRONLY | O_CREAT, 0644);  // without close-on-exec: a descriptor of the host's
  CHECK(leaked >= 3);
  const std::string body = std::string("echo \"$1|$2|$3\" > ") + out.string() + "\nif [ -e /dev/fd/" + std::to_string(leaked) + " ]; then echo leaked >> " +
                           out.string() + "; fi";
  HelperChannel channel;
  CHECK(channel.start(helper(body), {"a", "b c", "d"}));
  sleepMs(500);
  channel.stop();
  close(leaked);
  std::ifstream in(out);
  std::string first, second;
  std::getline(in, first);
  std::getline(in, second);
  CHECK(first == "a|b c|d");
#ifdef __APPLE__
  CHECK(second.empty());  // POSIX_SPAWN_CLOEXEC_DEFAULT
#endif
}

// Beside the module, except in a macOS bundle, where the helper is in Contents/Helpers (not among the bundle's executables).
static void testWhereTheHelperIs() {
  CHECK(helperBeside("/home/u/.clap/Otomancer.clap") == "/home/u/.clap/otomancer-ui-helper");
  CHECK(helperBeside("/home/u/.vst3/Otomancer.vst3/Contents/x86_64-linux/Otomancer.so") ==
        "/home/u/.vst3/Otomancer.vst3/Contents/x86_64-linux/otomancer-ui-helper");
  CHECK(helperBeside("/Library/Audio/Plug-Ins/CLAP/Otomancer.clap/Contents/MacOS/Otomancer") ==
        "/Library/Audio/Plug-Ins/CLAP/Otomancer.clap/Contents/Helpers/otomancer-ui-helper");
  CHECK(helperBeside("/a/Contents/MacOS/b/Otomancer") == "/a/Contents/MacOS/b/otomancer-ui-helper");  // only the bundle's own folder
}

// A helper that ignores the end of input is killed, and `stop` returns: it is never waited for without limit.
static void testAHelperThatDoesNotEndIsKilledAndStopReturns() {
  HelperChannel channel;
  CHECK(channel.start(helper("trap '' TERM HUP\nwhile true; do sleep 1; done"), {}));
  sleepMs(200);
  const auto t0 = std::chrono::steady_clock::now();
  channel.stop();
  CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(4));
}

int main() {
  testWhereTheHelperIs();
  testAHelperThatDoesNotEndIsKilledAndStopReturns();
  testWhatTheHelperSaidBeforeItDiedIsNotLost();
  testABrokenChannelWithALiveHelperIsUnreachableNotGone();
  testTooMuchUnreadOutputClosesTheChannelAtFlush();
  testTheHelperGetsItsArgumentsAndOnlyItsOwnDescriptors();
  std::filesystem::remove_all(kDir);
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("helper channel tests passed");
  return 0;
}
