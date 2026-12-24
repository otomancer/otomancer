// The spike's CLAP plugin (an instrument that makes no sound), built twice: SPIKE_HELPER=0 puts the webview in the host's process as
// a subview of the host's view, SPIKE_HELPER=1 puts it in wkspike-helper (inside the bundle, Contents/MacOS), whose borderless panel
// is kept over the host's view. Two identities, neither is the Otomancer Plugin's. Throwaway.
#import <AppKit/AppKit.h>

#include <clap/clap.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>

#include "protocol.h"
#include "spike_view.h"

#ifndef SPIKE_HELPER
#error "SPIKE_HELPER must be 0 (in-process) or 1 (helper process)"
#endif

extern char** environ;

namespace {

#if SPIKE_HELPER
constexpr const char* kId = "app.otomancer.spike.wkwebview-helper";
constexpr const char* kName = "Otomancer WK Spike (helper process)";
constexpr const char* kModel = "helper process";
#else
constexpr const char* kId = "app.otomancer.spike.wkwebview-inproc";
constexpr const char* kName = "Otomancer WK Spike (in-process)";
constexpr const char* kModel = "in-process";
#endif

std::atomic<int> g_instances{0};
constexpr uint32_t kMinW = 320, kMinH = 240, kStartW = 640, kStartH = 480;

using wkspike::spikeLog;

NSView* asView(const void* p) { return (__bridge NSView*)p; }

#if SPIKE_HELPER
// ---- process model "helper" -----------------------------------------------------------------------------------------------------
// macOS has no public way to put one process's view inside another's (no SetParent, no GtkPlug). The closest: the helper holds the
// webview in a borderless window of its own, and this side tells it, by lines on its stdin, where the host's view is on the screen.

std::string helperPath() {
  Dl_info info = {};
  if (!dladdr(reinterpret_cast<const void*>(&helperPath), &info) || !info.dli_fname) return {};
  std::string p = info.dli_fname;  // .../Contents/MacOS/<plugin>
  return p.substr(0, p.find_last_of('/') + 1) + "wkspike-helper";
}

class HelperProcess {
 public:
  ~HelperProcess() { stop(); }

  bool start(int instance, const std::string& logFile) {
    const std::string exe = helperPath();
    int fds[2];
    if (pipe(fds) != 0) return false;
    fcntl(fds[1], F_SETNOSIGPIPE, 1);  // a helper that died must not kill the host with SIGPIPE
    fcntl(fds[0], F_SETFD, FD_CLOEXEC);
    fcntl(fds[1], F_SETFD, FD_CLOEXEC);
    posix_spawn_file_actions_t actions;
    posix_spawn_file_actions_init(&actions);
    posix_spawn_file_actions_adddup2(&actions, fds[0], 0);
    // The helper's own output (a crash report, a dyld error) goes to the same log.
    posix_spawn_file_actions_addopen(&actions, 1, logFile.c_str(), O_WRONLY | O_APPEND | O_CREAT, 0644);
    posix_spawn_file_actions_adddup2(&actions, 1, 2);
    const std::string inst = std::to_string(instance), host = std::to_string(getpid());
    const char* argv[] = {exe.c_str(), "--instance", inst.c_str(), "--host-pid", host.c_str(), nullptr};
    posix_spawnattr_t attr;
    posix_spawnattr_init(&attr);
    posix_spawnattr_setflags(&attr, POSIX_SPAWN_CLOEXEC_DEFAULT);  // the helper inherits only stdin, stdout and stderr, none of the host's other descriptors
    pid_t pid = 0;
    const int rc = posix_spawn(&pid, exe.c_str(), &actions, &attr, const_cast<char* const*>(argv), environ);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attr);
    close(fds[0]);
    if (rc != 0) {
      spikeLog("plugin: could not start " + exe + ", error " + std::to_string(rc) + " (" + std::strerror(rc) + ")");
      close(fds[1]);
      return false;
    }
    pipe_ = fds[1];
    pid_ = pid;
    startedAt_ = std::chrono::steady_clock::now();
    spikeLog("plugin: started the helper " + exe + ", pid " + std::to_string(pid));
    return true;
  }

  void send(const std::string& line) {
    if (pipe_ >= 0 && write(pipe_, line.data(), line.size()) < 0) {
      spikeLog(std::string("plugin: write to the helper failed: ") + std::strerror(errno));
      close(pipe_);
      pipe_ = -1;
    }
  }

  // Logs once if the helper ended by itself (a crash, or macOS refusing to run it: "killed by signal 9" right after the start).
  void check() {
    if (pid_ <= 0 || reported_) return;
    int status = 0;
    if (waitpid(pid_, &status, WNOHANG) == pid_) {
      reported_ = true;
      const long ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - startedAt_).count();
      spikeLog("plugin: the helper pid " + std::to_string(pid_) + " ended by itself after " + std::to_string(ms) + " ms: " + describe(status));
      pid_ = -pid_;  // reaped
    }
  }

  bool alive() const { return pid_ > 0 && !reported_; }

  // The helper needs nothing from this thread to end (unlike a window parented across processes on Windows), so this waits at most
  // a short while, polling; a helper that does not end is killed (that one pid) and reaped.
  void stop() {
    if (pid_ == 0) return;
    if (pid_ > 0) {
      send("quit\n");
      if (pipe_ >= 0) close(pipe_);
      pipe_ = -1;
      int status = 0;
      const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(3);
      bool done = false;
      while (std::chrono::steady_clock::now() < until) {
        if (waitpid(pid_, &status, WNOHANG) == pid_) { done = true; break; }
        usleep(5000);
      }
      if (!done) {
        spikeLog("plugin: the helper pid " + std::to_string(pid_) + " did not end in 3 s: killed");
        kill(pid_, SIGKILL);
        waitpid(pid_, &status, 0);
      }
      spikeLog("plugin: the helper pid " + std::to_string(pid_) + " exited: " + describe(status));
    }
    if (pipe_ >= 0) close(pipe_);
    pipe_ = -1;
    pid_ = 0;
  }

 private:
  static std::string describe(int status) {
    if (WIFEXITED(status)) return "exit code " + std::to_string(WEXITSTATUS(status));
    if (WIFSIGNALED(status)) return "killed by signal " + std::to_string(WTERMSIG(status));
    return "status " + std::to_string(status);
  }
  int pipe_ = -1;
  pid_t pid_ = 0;  // negative: ended and reaped
  bool reported_ = false;
  std::chrono::steady_clock::time_point startedAt_;
};
#endif

struct Spike {
  clap_plugin plugin;
  const clap_host* host;
  int instance;
  uint32_t width = kStartW, height = kStartH;
  bool created = false;
  NSView* parent = nil;  // the host's view (not retained beyond the window's life: dropped in destroy)
#if SPIKE_HELPER
  std::unique_ptr<HelperProcess> helper;
  NSTimer* timer = nil;
  int sentWindow = -1;
  std::string lastFrame, shown, hiddenReason = "?";
#else
  std::unique_ptr<wkspike::SpikeView> view;
  std::chrono::steady_clock::time_point lastFocus{};
#endif
};
Spike* self(const clap_plugin* p) { return static_cast<Spike*>(p->plugin_data); }

#if SPIKE_HELPER
// Tells the helper where the host's view is, when it changed (and every second anyway, for a helper that started late).
void sendFrame(Spike* s, bool force) {
  if (!s->helper || !s->helper->alive() || !s->parent) return;
  NSView* v = s->parent;
  NSWindow* w = [v window];
  // The panel floats at the host window's level, so it is hidden whenever it could cover something that belongs to the host: another of
  // the host's windows in front of this one over the same area (a dialog, a floating window), a sheet or a modal window, or the host
  // being in the background (it would also float over other programs).
  std::string reason;
  const bool selftest = std::getenv("WKSPIKE_SELFTEST") != nullptr;
  if (!w || ![w isVisible]) reason = "the host window is not visible";
  else if ([w isMiniaturized]) reason = "the host window is minimised";
  else if ([v isHiddenOrHasHiddenAncestor]) reason = "the plugin view is hidden";
  else if (![NSApp isActive] && !selftest) reason = "the host application is not the active one (Cmd+Tab, or a host that never becomes active, such as a plugin process of its own)";
  else if ([NSApp modalWindow] || [w attachedSheet]) reason = "a modal window or sheet of the host is open";
  else {
    const NSRect mine = [w convertRectToScreen:[v convertRect:[v bounds] toView:nil]];
    for (NSWindow* other in [NSApp orderedWindows]) {  // front to back
      if (other == w) break;
      if ([other isVisible] && !NSIsEmptyRect(NSIntersectionRect(mine, [other frame]))) { reason = "another window of the host is in front: " + std::string([[other title] UTF8String] ?: ""); break; }
    }
  }
  const bool visible = reason.empty();
  if (reason != s->hiddenReason) {
    s->hiddenReason = reason;
    spikeLog(visible ? "panel: shown" : "panel: hidden because " + reason);
  }
  if (!visible) {
    if (s->shown != "hide") { s->helper->send("hide\n"); s->shown = "hide"; }
    return;
  }
  const NSRect inWindow = [v convertRect:[v bounds] toView:nil];
  const NSRect onScreen = [w convertRectToScreen:inWindow];
  const std::string frame = wkspike::formatFrame(static_cast<int>(std::lround(onScreen.origin.x)), static_cast<int>(std::lround(onScreen.origin.y)),
                                                 std::max(1, static_cast<int>(std::lround(onScreen.size.width))),
                                                 std::max(1, static_cast<int>(std::lround(onScreen.size.height))),
                                                 static_cast<int>([w windowNumber]), static_cast<int>([w level]));
  if (force || frame != s->lastFrame) { s->helper->send(frame); s->lastFrame = frame; }
  if (s->shown != "show") { s->helper->send("show\n"); s->shown = "show"; }
}
#endif

// The window ----------------------------------------------------------------------------------------------------------------------
bool guiSupported(const clap_plugin*, const char* api, bool floating) { return !floating && std::strcmp(api, CLAP_WINDOW_API_COCOA) == 0; }
bool guiPreferred(const clap_plugin*, const char** api, bool* floating) { *api = CLAP_WINDOW_API_COCOA; *floating = false; return true; }
bool guiCreate(const clap_plugin* p, const char* api, bool floating) {
  if (!guiSupported(p, api, floating)) return false;
  Spike* s = self(p);
  spikeLog(std::string("gui create, instance ") + std::to_string(s->instance) + ", model " + kModel);
  s->created = true;
#if !SPIKE_HELPER
  s->view = std::make_unique<wkspike::SpikeView>(kModel, s->instance);
  if (!s->view->loadedOK()) spikeLog("the webview did not come up (loadedOK is false)");
#endif
  return true;
}
void guiDestroy(const clap_plugin* p) {
  Spike* s = self(p);
  spikeLog("gui destroy, instance " + std::to_string(s->instance));
#if SPIKE_HELPER
  [s->timer invalidate];
  s->timer = nil;
  s->helper.reset();
  s->lastFrame.clear();
  s->shown.clear();
  s->hiddenReason = "?";
#else
  if (s->view && s->view->nsView()) [asView(s->view->nsView()) removeFromSuperview];
  s->view.reset();
#endif
  s->parent = nil;
  s->created = false;
}
bool guiScale(const clap_plugin*, double) { return false; }  // macOS: points, the system scales
bool guiGetSize(const clap_plugin* p, uint32_t* w, uint32_t* h) { *w = self(p)->width; *h = self(p)->height; return true; }
bool guiCanResize(const clap_plugin*) { return true; }
bool guiHints(const clap_plugin*, clap_gui_resize_hints_t* hints) {
  hints->can_resize_horizontally = hints->can_resize_vertically = true;
  hints->preserve_aspect_ratio = false;
  return true;
}
bool guiAdjust(const clap_plugin*, uint32_t* w, uint32_t* h) { *w = std::max(*w, kMinW); *h = std::max(*h, kMinH); return true; }
bool guiSetSize(const clap_plugin* p, uint32_t w, uint32_t h) {
  Spike* s = self(p);
  s->width = std::max(w, kMinW);
  s->height = std::max(h, kMinH);
  spikeLog("gui set_size " + std::to_string(s->width) + "x" + std::to_string(s->height));
#if SPIKE_HELPER
  sendFrame(s, false);
#else
  if (s->view && s->view->nsView()) [asView(s->view->nsView()) setFrame:NSMakeRect(0, 0, s->width, s->height)];
#endif
  return true;
}
bool guiSetParent(const clap_plugin* p, const clap_window* window) {
  Spike* s = self(p);
  if (!s->created || !window || std::strcmp(window->api, CLAP_WINDOW_API_COCOA) != 0 || !window->cocoa) return false;
  s->parent = (__bridge NSView*)window->cocoa;
  NSView* parent = s->parent;
  spikeLog("gui set_parent, view " + std::string([[parent description] UTF8String]).substr(0, 120));
#if SPIKE_HELPER
  s->helper = std::make_unique<HelperProcess>();
  if (!s->helper->start(s->instance, wkspike::logFilePath())) return false;
  s->shown.clear();
  s->lastFrame.clear();
  sendFrame(s, true);
  // The host's view moves with its window and its layout; there is no notification for every case, so look ten times a second.
  s->timer = [NSTimer timerWithTimeInterval:0.1 repeats:YES block:^(NSTimer*) {
    if (!s->helper) return;
    s->helper->check();
    static int tick = 0;
    sendFrame(s, (++tick % 10) == 0);
  }];
  [[NSRunLoop mainRunLoop] addTimer:s->timer forMode:NSRunLoopCommonModes];
  return true;
#else
  if (!s->view || !s->view->nsView()) return false;
  NSView* view = asView(s->view->nsView());
  [view setFrame:NSMakeRect(0, 0, s->width, s->height)];
  // The host resizes its own view (Bitwig does, without calling set_size): the webview follows it.
  [view setAutoresizingMask:NSViewWidthSizable | NSViewHeightSizable];
  [parent addSubview:view];
  Spike* sp = s;
  s->view->where = [sp]() {
    NSView* v = asView(sp->view->nsView());
    return std::string("in the host's view, window ") + ([v window] ? "yes" : "NOT yet");
  };
  // The focus. Called from the page's bindings. Not while the focus is already in the webview, and at most one call in 500 ms: taking
  // the focus makes the page fire focusin, which would call this again (the loop of the Windows spike).
  s->view->onFocus = [sp](bool wantPage) {
    NSView* v = asView(sp->view->nsView());
    NSWindow* w = [v window];
    if (!w) return;
    if (wantPage) {
      id first = [w firstResponder];
      if ([first isKindOfClass:[NSView class]] && [(NSView*)first isDescendantOf:v]) return;
      const auto now = std::chrono::steady_clock::now();
      if (now - sp->lastFocus < std::chrono::milliseconds(500)) return;
      sp->lastFocus = now;
      const BOOL ok = [w makeFirstResponder:v];
      spikeLog(std::string("focus to the page (a text field): ") + (ok ? "ok" : "refused"));
    } else if (sp->view->policy() == "release") {
      id first = [w firstResponder];
      if (!([first isKindOfClass:[NSView class]] && [(NSView*)first isDescendantOf:v])) return;  // already not in the page
      NSResponder* to = sp->view->target() == "root" ? (NSResponder*)[w contentView] : (NSResponder*)sp->parent;
      const BOOL ok = [w makeFirstResponder:to];
      spikeLog(std::string("focus released to ") + sp->view->target() + ": " + (ok ? "ok" : "refused") + ", first responder now " +
               std::string([[[w firstResponder] description] UTF8String]).substr(0, 80));
    }
  };
  // "forward": the page keeps the focus and the space bar is sent into the host's responder chain.
  s->view->onSpace = [sp](bool down) {
    NSView* v = asView(sp->view->nsView());
    NSWindow* w = [v window];
    if (!w) return;
    NSEvent* e = [NSEvent keyEventWithType:down ? NSEventTypeKeyDown : NSEventTypeKeyUp location:NSZeroPoint modifierFlags:0
                                 timestamp:[[NSProcessInfo processInfo] systemUptime] windowNumber:[w windowNumber] context:nil
                                characters:@" " charactersIgnoringModifiers:@" " isARepeat:NO keyCode:49];
    NSResponder* to = sp->view->target() == "root" ? (NSResponder*)w : (NSResponder*)sp->parent;
    if (down) [to keyDown:e]; else [to keyUp:e];
    spikeLog(std::string("space ") + (down ? "down" : "up") + " handed to the host's " + sp->view->target());
  };
  return true;
#endif
}
bool guiTransient(const clap_plugin*, const clap_window*) { return false; }
void guiTitle(const clap_plugin*, const char*) {}
bool guiShow(const clap_plugin* p) {
  Spike* s = self(p);
#if SPIKE_HELPER
  sendFrame(s, true);
#else
  if (s->view && s->view->nsView()) [asView(s->view->nsView()) setHidden:NO];
#endif
  return true;
}
bool guiHide(const clap_plugin* p) {
  Spike* s = self(p);
#if SPIKE_HELPER
  if (s->helper) { s->helper->send("hide\n"); s->shown = "hide"; }
#else
  if (s->view && s->view->nsView()) [asView(s->view->nsView()) setHidden:YES];
#endif
  return true;
}
const clap_plugin_gui gui = {guiSupported, guiPreferred, guiCreate, guiDestroy, guiScale, guiGetSize, guiCanResize,
                             guiHints, guiAdjust, guiSetSize, guiSetParent, guiTransient, guiTitle, guiShow, guiHide};

// Ports: no input, one stereo output, notes in. The plugin is silent. ---------------------------------------------------------------
uint32_t audioCount(const clap_plugin*, bool isInput) { return isInput ? 0 : 1; }
bool audioInfo(const clap_plugin*, uint32_t index, bool isInput, clap_audio_port_info* info) {
  if (isInput || index != 0) return false;
  info->id = 0;
  std::strcpy(info->name, "main");
  info->channel_count = 2;
  info->flags = CLAP_AUDIO_PORT_IS_MAIN;
  info->port_type = CLAP_PORT_STEREO;
  info->in_place_pair = CLAP_INVALID_ID;
  return true;
}
const clap_plugin_audio_ports audioPorts = {audioCount, audioInfo};
uint32_t noteCount(const clap_plugin*, bool isInput) { return isInput ? 1 : 0; }
bool noteInfo(const clap_plugin*, uint32_t index, bool isInput, clap_note_port_info* info) {
  if (!isInput || index != 0) return false;
  info->id = 0;
  info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
  info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
  std::strcpy(info->name, "notes");
  return true;
}
const clap_plugin_note_ports notePorts = {noteCount, noteInfo};

// The plugin -----------------------------------------------------------------------------------------------------------------------
bool init(const clap_plugin*) { return true; }
void destroy(const clap_plugin* p) {
  if (self(p)->created) guiDestroy(p);
  delete self(p);
}
bool activate(const clap_plugin*, double, uint32_t, uint32_t) { return true; }
void deactivate(const clap_plugin*) {}
bool startProcessing(const clap_plugin*) { return true; }
void stopProcessing(const clap_plugin*) {}
void reset(const clap_plugin*) {}
clap_process_status process(const clap_plugin*, const clap_process* pr) {
  for (uint32_t o = 0; o < pr->audio_outputs_count; ++o)
    for (uint32_t c = 0; c < pr->audio_outputs[o].channel_count; ++c)
      if (pr->audio_outputs[o].data32) std::memset(pr->audio_outputs[o].data32[c], 0, pr->frames_count * sizeof(float));
  return CLAP_PROCESS_CONTINUE;
}
const void* getExtension(const clap_plugin*, const char* id) {
  if (!std::strcmp(id, CLAP_EXT_GUI)) return &gui;
  if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &audioPorts;
  if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) return &notePorts;
  return nullptr;
}
void onMainThread(const clap_plugin*) {}

const char* const kFeatures[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, CLAP_PLUGIN_FEATURE_STEREO, nullptr};
const clap_plugin_descriptor descriptor = {CLAP_VERSION, kId, kName, "Otomancer spike (throwaway)", "https://otomancer.app", "", "",
                                           "0.0.1", "A WKWebView window experiment. Makes no sound. Not the Otomancer Plugin.", kFeatures};

const clap_plugin* createPlugin(const clap_host* host) {
  auto* s = new Spike;
  s->plugin = {&descriptor, s, init, destroy, activate, deactivate, startProcessing, stopProcessing, reset, process, getExtension, onMainThread};
  s->host = host;
  s->instance = ++g_instances;
  spikeLog("plugin created, instance " + std::to_string(s->instance) + ", model " + kModel + ", host " + (host && host->name ? host->name : "?") +
           (host && host->version ? std::string(" ") + host->version : ""));
  return &s->plugin;
}

uint32_t factoryCount(const clap_plugin_factory*) { return 1; }
const clap_plugin_descriptor* factoryDescriptor(const clap_plugin_factory*, uint32_t i) { return i == 0 ? &descriptor : nullptr; }
const clap_plugin* factoryCreate(const clap_plugin_factory*, const clap_host* host, const char* id) {
  return std::strcmp(id, kId) == 0 ? createPlugin(host) : nullptr;
}
const clap_plugin_factory factory = {factoryCount, factoryDescriptor, factoryCreate};

}  // namespace

extern "C" {
bool spike_entry_init(const char* path) { spikeLog(std::string("plugin loaded: ") + (path ? path : "?") + ", model " + kModel); return true; }
void spike_entry_deinit(void) {}
const void* spike_entry_get_factory(const char* id) { return std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) == 0 ? &factory : nullptr; }
}
