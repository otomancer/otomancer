#include "helper_channel.h"

#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cerrno>
#include <cstdlib>

extern char** environ;

namespace otomancer {

namespace {
constexpr size_t kMaxLine = 64u << 20;  // a line longer than this is not a message
#ifdef MSG_NOSIGNAL
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;  // macOS: SO_NOSIGPIPE on the socket instead (start)
#endif
}  // namespace

std::string helperPath() {
  if (const char* over = std::getenv("OTOMANCER_UI_HELPER")) return over;
  Dl_info info{};
  if (!dladdr(reinterpret_cast<const void*>(&helperPath), &info) || !info.dli_fname) return "otomancer-ui-helper";
  return helperBeside(info.dli_fname);
}

std::string helperBeside(const std::string& module) {
  const std::string directory = module.substr(0, module.find_last_of('/') + 1);
  const std::string macos = "/Contents/MacOS/";
  if (directory.size() >= macos.size() && directory.compare(directory.size() - macos.size(), macos.size(), macos) == 0)
    return directory.substr(0, directory.size() - macos.size()) + "/Contents/Helpers/otomancer-ui-helper";
  return directory + "otomancer-ui-helper";
}

bool HelperChannel::start(const std::string& path, const std::vector<std::string>& args, const char* errorFile) {
  stop();
  int fds[2];
  if (socketpair(AF_UNIX, SOCK_STREAM, 0, fds) != 0) return false;
  posix_spawn_file_actions_t actions;
  posix_spawn_file_actions_init(&actions);
  posix_spawn_file_actions_adddup2(&actions, fds[1], 0);  // the helper's end is its standard input and output
  posix_spawn_file_actions_adddup2(&actions, fds[1], 1);
  posix_spawnattr_t attr;
  posix_spawnattr_init(&attr);
  // The Plugin host's thread may block signals (an audio or a UI thread often does), and what a thread blocks, a child inherits: start the
  // helper with none blocked and the default action for the one it ignores itself.
  sigset_t none, ignored;
  sigemptyset(&none);
  sigemptyset(&ignored);
  sigaddset(&ignored, SIGPIPE);
  posix_spawnattr_setsigmask(&attr, &none);
  posix_spawnattr_setsigdefault(&attr, &ignored);
  short flags = POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF;
#ifdef POSIX_SPAWN_CLOEXEC_DEFAULT
  // macOS: the helper inherits only what is named here, not the Plugin host's other descriptors; so its standard error is named too.
  flags |= POSIX_SPAWN_CLOEXEC_DEFAULT;
  posix_spawn_file_actions_addopen(&actions, 2, errorFile ? errorFile : "/dev/null", O_WRONLY | O_APPEND | O_CREAT, 0644);
#else
  if (errorFile) posix_spawn_file_actions_addopen(&actions, 2, errorFile, O_WRONLY | O_APPEND | O_CREAT, 0644);
#endif
  posix_spawnattr_setflags(&attr, flags);
  std::vector<char*> argv{const_cast<char*>(path.c_str())};
  for (const std::string& a : args) argv.push_back(const_cast<char*>(a.c_str()));
  argv.push_back(nullptr);
  fcntl(fds[0], F_SETFD, FD_CLOEXEC);  // ours is not the helper's, nor any later child's
  fcntl(fds[1], F_SETFD, FD_CLOEXEC);  // (the dup2 above clears the flag on the copies)
#ifdef SO_NOSIGPIPE
  const int one = 1;
  setsockopt(fds[0], SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);  // a helper that died must not kill the Plugin host with SIGPIPE
#endif
  const int rc = posix_spawn(&child_, path.c_str(), &actions, &attr, argv.data(), environ);
  posix_spawn_file_actions_destroy(&actions);
  posix_spawnattr_destroy(&attr);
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

void HelperChannel::stop() {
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
  for (int i = 0; i < 100; ++i) {  // killed: it is gone at once unless it is stuck in the kernel, which is not waited for
    if (waitpid(child_, nullptr, WNOHANG) != 0) break;
    usleep(10000);
  }
  child_ = -1;
}

bool HelperChannel::command(const char* text) {
  if (socket_ < 0) return false;
  out_ += text;
  writeOut();
  return true;
}

void HelperChannel::append(std::string_view line) {
  if (socket_ < 0) return;
  out_.append(line);
  out_ += '\n';
}

void HelperChannel::flush() {
  writeOut();
  if (out_.size() > kMaxLine) closeSocket();  // a helper that stopped reading
}

WindowStatus HelperChannel::pump(const std::function<void(std::string_view)>& onLine) {
  if (socket_ < 0) return WindowStatus::Unreachable;
  readLines(onLine);  // first: what the helper wrote before it died is still its last word
  if (child_ > 0 && waitpid(child_, nullptr, WNOHANG) == child_) {  // the helper died
    child_ = -1;
    closeSocket();
    return WindowStatus::Gone;
  }
  return WindowStatus::Open;
}

void HelperChannel::writeOut() {
  while (socket_ >= 0 && !out_.empty()) {
    const ssize_t n = send(socket_, out_.data(), out_.size(), kSendFlags);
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

void HelperChannel::readLines(const std::function<void(std::string_view)>& onLine) {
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
    if (end - start <= kMaxLine) onLine(std::string_view(in_).substr(start, end - start));
    start = end + 1;
  }
  in_.erase(0, start);
}

void HelperChannel::closeSocket() {
  if (socket_ >= 0) close(socket_);
  socket_ = -1;
}

}  // namespace otomancer
