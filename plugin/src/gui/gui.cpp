#include "gui.h"

#include <algorithm>
#include <cstring>
#include <memory>

#include "plugin.h"

#if defined(__linux__)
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

extern char** environ;

namespace otomancer {

namespace {
constexpr uint32_t kTimerMs = 16;                   // the window and the instance talk this often
constexpr size_t kMaxLine = 64u << 20;              // a line longer than this is not a message
constexpr uint32_t kDefaultWidth = 960, kDefaultHeight = 600;
constexpr uint32_t kMinWidth = 480, kMinHeight = 320;  // the narrowest layout the UI supports is settled with the window's behaviour
}  // namespace

std::string helperPath() {
  if (const char* over = std::getenv("OTOMANCER_UI_HELPER")) return over;
  Dl_info info{};
  if (!dladdr(reinterpret_cast<const void*>(&helperPath), &info) || !info.dli_fname) return "otomancer-ui-helper";
  const std::string module = info.dli_fname;
  return module.substr(0, module.find_last_of('/') + 1) + "otomancer-ui-helper";
}

class GuiController {
 public:
  GuiController(const clap_plugin* plugin, const clap_host* host, UiBridge* bridge) : plugin_(plugin), host_(host), bridge_(bridge) {}
  ~GuiController() { destroy(); }

  bool create(const char* api, bool floating) {
    if (floating || !api || std::strcmp(api, CLAP_WINDOW_API_X11) != 0) return false;
    timers_ = static_cast<const clap_host_timer_support*>(host_ && host_->get_extension ? host_->get_extension(host_, CLAP_EXT_TIMER_SUPPORT) : nullptr);
    return timers_ && timers_->register_timer;  // without a timer the instance and the window could not talk
  }

  void destroy() {
    stopChild();
    if (timerId_ != CLAP_INVALID_ID && timers_ && timers_->unregister_timer) timers_->unregister_timer(host_, timerId_);
    timerId_ = CLAP_INVALID_ID;
  }

  bool setParent(const clap_window* window) {
    if (!window || !timers_) return false;
    stopChild();
    int fds[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, fds) != 0) return false;
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, fds[1], 0);  // the helper's end is its standard input and output
    posix_spawn_file_actions_adddup2(&actions, fds[1], 1);
    const std::string path = helperPath();
    char xid[32], w[16], h[16];
    std::snprintf(xid, sizeof xid, "0x%lx", static_cast<unsigned long>(window->x11));
    std::snprintf(w, sizeof w, "%u", width_);
    std::snprintf(h, sizeof h, "%u", height_);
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
    if (timerId_ == CLAP_INVALID_ID) timers_->register_timer(host_, kTimerMs, &timerId_);
    return true;
  }

  bool show() { return command("show\n"); }
  bool hide() { return command("hide\n"); }
  bool setSize(uint32_t w, uint32_t h) {
    width_ = w;
    height_ = h;
    char text[48];
    std::snprintf(text, sizeof text, "size %u %u\n", w, h);
    command(text);
    return true;
  }
  void adjustSize(uint32_t* w, uint32_t* h) const {
    *w = std::max(*w, kMinWidth);
    *h = std::max(*h, kMinHeight);
  }
  uint32_t width() const { return width_; }
  uint32_t height() const { return height_; }

  void onTimer(clap_id id) {
    if (id != timerId_ || socket_ < 0) return;
    if (child_ > 0 && waitpid(child_, nullptr, WNOHANG) == child_) {  // the helper died: the window stays empty
      child_ = -1;
      closeSocket();
      bridge_->closed();
      return;
    }
    readLines();
    for (const std::string& line : bridge_->poll()) {
      out_ += line;
      out_ += '\n';
    }
    writeOut();
    if (out_.size() > kMaxLine) closeSocket();  // a helper that stopped reading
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
  void readLines() {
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
      if (end - start <= kMaxLine) bridge_->fromUi(std::string_view(in_).substr(start, end - start));
      start = end + 1;
    }
    in_.erase(0, start);
  }
  void closeSocket() {
    if (socket_ >= 0) close(socket_);
    socket_ = -1;
  }
  void stopChild() {
    if (child_ > 0) bridge_->closed();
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

  const clap_plugin* plugin_;
  const clap_host* host_;
  UiBridge* bridge_;
  const clap_host_timer_support* timers_ = nullptr;
  clap_id timerId_ = CLAP_INVALID_ID;
  pid_t child_ = -1;
  int socket_ = -1;
  std::string in_, out_;
  uint32_t width_ = kDefaultWidth, height_ = kDefaultHeight;
};

namespace {
GuiController* gui(const clap_plugin* p) { return guiOf(p); }

bool isApiSupported(const clap_plugin*, const char* api, bool floating) { return !floating && api && std::strcmp(api, CLAP_WINDOW_API_X11) == 0; }
bool getPreferredApi(const clap_plugin*, const char** api, bool* floating) {
  *api = CLAP_WINDOW_API_X11;
  *floating = false;
  return true;
}
bool guiCreate(const clap_plugin* p, const char* api, bool floating) { return gui(p)->create(api, floating); }
void guiDestroy(const clap_plugin* p) { gui(p)->destroy(); }
bool setScale(const clap_plugin*, double) { return false; }
bool getSize(const clap_plugin* p, uint32_t* w, uint32_t* h) {
  *w = gui(p)->width();
  *h = gui(p)->height();
  return true;
}
bool canResize(const clap_plugin*) { return true; }
bool getResizeHints(const clap_plugin*, clap_gui_resize_hints_t* hints) {
  *hints = {};
  hints->can_resize_horizontally = hints->can_resize_vertically = true;
  return true;
}
bool adjustSize(const clap_plugin* p, uint32_t* w, uint32_t* h) {
  gui(p)->adjustSize(w, h);
  return true;
}
bool setSize(const clap_plugin* p, uint32_t w, uint32_t h) { return gui(p)->setSize(w, h); }
bool setParent(const clap_plugin* p, const clap_window* window) { return gui(p)->setParent(window); }
bool setTransient(const clap_plugin*, const clap_window*) { return false; }
void suggestTitle(const clap_plugin*, const char*) {}
bool show(const clap_plugin* p) { return gui(p)->show(); }
bool hide(const clap_plugin* p) { return gui(p)->hide(); }

const clap_plugin_gui kGui = {isApiSupported, getPreferredApi, guiCreate, guiDestroy, setScale, getSize, canResize, getResizeHints, adjustSize, setSize, setParent, setTransient, suggestTitle, show, hide};
void onTimer(const clap_plugin* p, clap_id id) { gui(p)->onTimer(id); }
const clap_plugin_timer_support kTimerSupport = {onTimer};
}  // namespace

const clap_plugin_gui* guiExtension() { return &kGui; }
const clap_plugin_timer_support* timerSupportExtension() { return &kTimerSupport; }
GuiController* createGui(const clap_plugin* plugin, const clap_host* host, UiBridge* bridge) { return new GuiController(plugin, host, bridge); }
void destroyGui(GuiController* g) { delete g; }

}  // namespace otomancer

#else  // no window on this platform yet

namespace otomancer {
std::string helperPath() { return {}; }
class GuiController {};
const clap_plugin_gui* guiExtension() { return nullptr; }
const clap_plugin_timer_support* timerSupportExtension() { return nullptr; }
GuiController* createGui(const clap_plugin*, const clap_host*, UiBridge*) { return nullptr; }
void destroyGui(GuiController*) {}
}  // namespace otomancer

#endif
