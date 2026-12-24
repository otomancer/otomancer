#include "helper_process_window.h"

#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "window_backend.h"

extern char** environ;

namespace otomancer {

namespace {
constexpr size_t kMaxLine = 64u << 20;  // a line longer than this is not a message
}  // namespace

std::string helperPath() {
  if (const char* over = std::getenv("OTOMANCER_UI_HELPER")) return over;
  Dl_info info{};
  if (!dladdr(reinterpret_cast<const void*>(&helperPath), &info) || !info.dli_fname) return "otomancer-ui-helper";
  const std::string module = info.dli_fname;
  return module.substr(0, module.find_last_of('/') + 1) + "otomancer-ui-helper";
}

namespace {

class HelperProcessWindow final : public WindowBackend {
 public:
  ~HelperProcessWindow() override { detach(); }

  const char* api() const override { return CLAP_WINDOW_API_X11; }

  bool attach(const clap_window* window, WindowSize size) override {
    detach();
    int fds[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, fds) != 0) return false;
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, fds[1], 0);  // the helper's end is its standard input and output
    posix_spawn_file_actions_adddup2(&actions, fds[1], 1);
    const std::string path = helperPath();
    char xid[32], w[16], h[16];
    std::snprintf(xid, sizeof xid, "0x%lx", static_cast<unsigned long>(window->x11));
    std::snprintf(w, sizeof w, "%u", size.width);
    std::snprintf(h, sizeof h, "%u", size.height);
    char* argv[] = {const_cast<char*>(path.c_str()), xid, w, h, nullptr};
    fcntl(fds[0], F_SETFD, FD_CLOEXEC);  // ours is not the helper's, nor any later child's
    fcntl(fds[1], F_SETFD, FD_CLOEXEC);  // (the dup2 above clears the flag on the copies)
    const int rc = posix_spawn(&child_, path.c_str(), &actions, nullptr, argv, environ);
    posix_spawn_file_actions_destroy(&actions);
    close(fds[1]);
    if (rc != 0) {
      close(fds[0]);
      child_ = -1;
      return false;
    }
    fcntl(fds[0], F_SETFL, fcntl(fds[0], F_GETFL) | O_NONBLOCK);
    socket_ = fds[0];
    in_.clear();
    out_.clear();
    return true;
  }

  void detach() override {
    closeSocket();  // end of input makes the helper quit
    if (child_ <= 0) return;
    for (int i = 0; i < 100; ++i) {
      if (waitpid(child_, nullptr, WNOHANG) != 0) {
        child_ = -1;
        return;
      }
      usleep(10000);
    }
    kill(child_, SIGKILL);
    waitpid(child_, nullptr, 0);
    child_ = -1;
  }

  bool show() override { return command("show\n"); }
  bool hide() override { return command("hide\n"); }
  bool setSize(WindowSize size) override {
    char text[48];
    std::snprintf(text, sizeof text, "size %u %u\n", size.width, size.height);
    return command(text);
  }

  void toPage(std::string_view line) override {
    if (socket_ < 0) return;
    out_.append(line);
    out_ += '\n';
  }

  void flush() override {
    writeOut();
    if (out_.size() > kMaxLine) closeSocket();  // a helper that stopped reading
  }

  WindowStatus pump(WindowEvents& events) override {
    if (socket_ < 0) return WindowStatus::Unreachable;
    readLines(events);  // first: what the helper wrote before it died is still its last word
    if (child_ > 0 && waitpid(child_, nullptr, WNOHANG) == child_) {  // the helper died
      child_ = -1;
      closeSocket();
      return WindowStatus::Gone;
    }
    return WindowStatus::Open;
  }

 private:
  bool command(const char* text) {
    if (socket_ < 0) return false;
    out_ += text;
    writeOut();
    return true;
  }
  void writeOut() {
    while (socket_ >= 0 && !out_.empty()) {
      const ssize_t n = send(socket_, out_.data(), out_.size(), MSG_NOSIGNAL);
      if (n > 0) {
        out_.erase(0, static_cast<size_t>(n));
      } else if (n < 0 && errno == EINTR) {
        continue;
      } else {
        if (n < 0 && errno != EAGAIN && errno != EWOULDBLOCK) closeSocket();
        return;
      }
    }
  }
  void readLines(WindowEvents& events) {
    char chunk[65536];
    for (;;) {
      const ssize_t n = recv(socket_, chunk, sizeof chunk, 0);
      if (n > 0) {
        in_.append(chunk, static_cast<size_t>(n));
        if (in_.size() > kMaxLine + sizeof chunk) {  // never a newline in sight
          in_.clear();
          return;
        }
      } else if (n < 0 && errno == EINTR) {
        continue;
      } else {
        if (n == 0 || (errno != EAGAIN && errno != EWOULDBLOCK)) closeSocket();
        break;
      }
    }
    size_t start = 0, end;
    while ((end = in_.find('\n', start)) != std::string::npos) {
      if (end - start <= kMaxLine) fromHelper(events, std::string_view(in_).substr(start, end - start));
      start = end + 1;
    }
    in_.erase(0, start);
  }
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
  void closeSocket() {
    if (socket_ >= 0) close(socket_);
    socket_ = -1;
  }

  pid_t child_ = -1;
  int socket_ = -1;
  std::string in_, out_;
};

}  // namespace

std::unique_ptr<WindowBackend> makeWindowBackend() { return std::make_unique<HelperProcessWindow>(); }
bool windowAvailable() { return true; }

}  // namespace otomancer
