// The channel to a window's helper process, for the platforms whose window is one (Linux, macOS; ADR 0006): a socket pair that is the
// helper's standard input and output, one line per message, and the helper's life. What the lines mean is each platform's own
// (helper_process_window.cpp, macos_window.mm); what happens when the channel breaks, or the helper ends, is the same everywhere.
#pragma once
#include <functional>
#include <string>
#include <string_view>
#include <sys/types.h>
#include <vector>

#include "window_backend.h"

namespace otomancer {

// The helper process is the executable `otomancer-ui-helper` next to the module that holds this code, unless OTOMANCER_UI_HELPER names
// another (tests).
std::string helperPath();
// Where the helper is for a module at `module`: beside it, except in a macOS bundle (`.../Contents/MacOS/<name>`), where it is in
// `.../Contents/Helpers`, the place a bundle keeps its helper programs (a scanner that looks at every file of Contents/MacOS does not see it).
std::string helperBeside(const std::string& module);

class HelperChannel {
 public:
  ~HelperChannel() { stop(); }

  // Starts `path` with `args` (after argv[0]); the helper's standard input and output are the channel. `errorFile`, when it is not null, is
  // where its standard error is appended to (on macOS a crash report or a dyld message would otherwise be lost). False if it did not start.
  bool start(const std::string& path, const std::vector<std::string>& args, const char* errorFile = nullptr);
  // Closes the channel (end of input makes the helper quit) and waits for the helper, a second at most: then it is killed, and waited for
  // another second at most (a process that does not die is left, never waited for without limit on the Plugin host's main thread).
  // Harmless when idle.
  void stop();
  bool reachable() const { return socket_ >= 0; }
  // The helper's process id (0 when there is none).
  pid_t pid() const { return child_ > 0 ? child_ : 0; }

  // Sends one command now (false if the channel is not there).
  bool command(const char* text);
  // One line, kept until `flush`.
  void append(std::string_view line);
  // Sends what is kept; closes the channel if the helper has stopped reading and the backlog grew past the limit.
  void flush();
  // Hands every line the helper wrote to `onLine` (its last words too, if it has died), then says whether it is there.
  WindowStatus pump(const std::function<void(std::string_view)>& onLine);

 private:
  void writeOut();
  void readLines(const std::function<void(std::string_view)>& onLine);
  void closeSocket();

  pid_t child_ = -1;
  int socket_ = -1;
  std::string in_, out_;
};

}  // namespace otomancer
