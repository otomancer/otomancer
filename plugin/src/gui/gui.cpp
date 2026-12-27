#include "gui.h"

#include <algorithm>
#include <cstring>
#include <string>
#include <utility>

#include "gui_controller.h"
#include "plugin.h"
#include "ui_log.h"

namespace otomancer {

namespace {
constexpr uint32_t kTimerMs = 16;  // the window and the instance talk this often
}  // namespace

GuiController::GuiController(const clap_host* host, UiBridge* bridge, std::unique_ptr<WindowBackend> backend)
    : host_(host), bridge_(bridge), backend_(std::move(backend)) {}

GuiController::~GuiController() { destroy(); }

bool GuiController::isApiSupported(const char* api, bool floating) const { return backend_ && !floating && api && std::strcmp(api, backend_->api()) == 0; }

bool GuiController::create(const char* api, bool floating) {
  if (!isApiSupported(api, floating)) {
    uiLog("gui create refused: api %s floating=%d is not supported (this window is %s, embedded only)", api ? api : "(null)", floating ? 1 : 0, backend_ ? backend_->api() : "(no backend)");
    return false;
  }
  timers_ = static_cast<const clap_host_timer_support*>(host_ && host_->get_extension ? host_->get_extension(host_, CLAP_EXT_TIMER_SUPPORT) : nullptr);
  hostGui_ = static_cast<const clap_host_gui*>(host_ && host_->get_extension ? host_->get_extension(host_, CLAP_EXT_GUI) : nullptr);
  uiLog("host get_extension id=%s offered=%s (register_timer %s)", CLAP_EXT_TIMER_SUPPORT, timers_ ? "yes" : "no", timers_ && timers_->register_timer ? "set" : "missing");
  uiLog("host get_extension id=%s offered=%s (request_resize %s)", CLAP_EXT_GUI, hostGui_ ? "yes" : "no", hostGui_ && hostGui_->request_resize ? "set" : "missing");
  scale_ = sanitizedScale(backend_->scale());
  css_ = loadWindowSize();
  size_ = toPhysical(css_, scale_);  // the Plugin host asks the size before it gives us a parent
  resized_ = false;
  const bool ok = timers_ && timers_->register_timer;  // without a timer the instance and the window could not talk
  uiLog("gui create: scale=%.2f size=%ux%u (physical) css=%ux%u -> %s", scale_, size_.width, size_.height, css_.width, css_.height,
        ok ? "ok" : "refused: the host offers no timer support");
  return ok;
}

void GuiController::destroy() {
  if (open_) backend_->pump(*this);  // a size the window reported since the last tick
  if (resized_) saveWindowSize(css_);
  resized_ = false;
  closeWindow();
  if (timerId_ != CLAP_INVALID_ID && timers_ && timers_->unregister_timer) timers_->unregister_timer(host_, timerId_);
  timerId_ = CLAP_INVALID_ID;
}

bool GuiController::setParent(const clap_window* window) {
  if (!window || !timers_) {
    uiLog("gui set_parent refused: %s", !window ? "no window given" : "create did not run (or found no timer support)");
    return false;
  }
  closeWindow();
  if (!backend_ || !backend_->attach(window, size_)) {
    uiLog("gui set_parent refused: %s", backend_ ? "the backend could not attach" : "no backend");
    return false;
  }
  open_ = true;
  firstTick_ = true;
  firstMessage_ = true;
  if (timerId_ == CLAP_INVALID_ID) {
    const bool registered = timers_->register_timer(host_, kTimerMs, &timerId_);
    uiLog("host timer register_timer period=%ums -> %d id=%u", kTimerMs, registered ? 1 : 0, static_cast<unsigned>(timerId_));
  } else {
    uiLog("host timer already registered id=%u", static_cast<unsigned>(timerId_));
  }
  return true;
}

bool GuiController::show() {
  if (!open_) uiLog("gui show: no window is open (set_parent did not succeed)");
  return open_ && backend_->show();
}
bool GuiController::hide() {
  if (!open_) uiLog("gui hide: no window is open (set_parent did not succeed)");
  return open_ && backend_->hide();
}

bool GuiController::setSize(uint32_t w, uint32_t h) {
  resized({w, h});
  if (open_) backend_->setSize({w, h});
  else uiLog("gui set_size: no window is open yet, size kept");
  return true;
}

void GuiController::adjustSize(uint32_t* w, uint32_t* h) const {
  const WindowSize minimum = minimumAt(scale_);
  const WindowSize size = {std::max(*w, minimum.width), std::max(*h, minimum.height)};
  *w = size.width;
  *h = size.height;
}

void GuiController::onTimer(clap_id id) {
  if (id != timerId_ || !open_) return;
  if (firstTick_) {
    firstTick_ = false;
    uiLog("timer: first tick id=%u", static_cast<unsigned>(id));
  }
  const WindowStatus status = backend_->pump(*this);
  if (status == WindowStatus::Gone) {  // the window went away on its own: it stays empty
    uiLog("timer: the window went away on its own");
    closeWindow();
    return;
  }
  if (status == WindowStatus::Unreachable) return;  // dealt with at the end
  for (const std::string& line : bridge_->poll()) backend_->toPage(line);
  backend_->flush();
}

void GuiController::fromPage(std::string_view line) {
  if (firstMessage_) {  // only that it came, and how long: what the page says is never logged
    firstMessage_ = false;
    uiLog("page: first message received (%zu bytes)", line.size());
  }
  bridge_->fromUi(line);
}

void GuiController::resized(WindowSize size) {
  if (size.width == size_.width && size.height == size_.height) return;
  size_ = size;
  css_ = toCss(size, scale_);
  resized_ = true;
}

void GuiController::scaled(double scale) {
  scale = sanitizedScale(scale);
  if (scale == scale_) return;
  scale_ = scale;
  // The same layout on the new display: as many CSS pixels as the player chose, if the host agrees. If it does not, the window is what it
  // was (`size_` is the window's, and `get_size` says so) and what is remembered is untouched.
  const WindowSize want = toPhysical(css_, scale_);
  if (hostGui_ && hostGui_->request_resize && hostGui_->request_resize(host_, want.width, want.height)) size_ = want;
}

void GuiController::closeWindow() {
  if (open_) uiLog("window closed");
  if (open_) bridge_->closed();
  open_ = false;
  if (backend_) backend_->detach();
}

// --- the CLAP extensions, over the controller of the instance ---
namespace {
GuiController* gui(const clap_plugin* p) { return guiOf(p); }

bool isApiSupported(const clap_plugin* p, const char* api, bool floating) {
  const bool r = gui(p) && gui(p)->isApiSupported(api, floating);
  uiLog("gui.is_api_supported api=%s floating=%d -> %d%s", api ? api : "(null)", floating ? 1 : 0, r ? 1 : 0, gui(p) ? "" : " (no controller)");
  return r;
}
bool getPreferredApi(const clap_plugin* p, const char** api, bool* floating) {
  if (!gui(p) || !gui(p)->api()) {
    uiLog("gui.get_preferred_api -> 0%s", gui(p) ? " (no backend)" : " (no controller)");
    return false;
  }
  *api = gui(p)->api();
  *floating = false;
  uiLog("gui.get_preferred_api -> 1 api=%s floating=0", *api);
  return true;
}
bool guiCreate(const clap_plugin* p, const char* api, bool floating) {
  const bool r = gui(p) && gui(p)->create(api, floating);
  uiLog("gui.create api=%s floating=%d -> %d", api ? api : "(null)", floating ? 1 : 0, r ? 1 : 0);
  return r;
}
void guiDestroy(const clap_plugin* p) {
  uiLog("gui.destroy");
  if (gui(p)) gui(p)->destroy();
}
bool setScale(const clap_plugin*, double scale) {
  uiLog("gui.set_scale scale=%g -> 0 (not used: the system is asked)", scale);
  return false;
}
bool getSize(const clap_plugin* p, uint32_t* w, uint32_t* h) {
  if (!gui(p)) {
    uiLog("gui.get_size -> 0 (no controller)");
    return false;
  }
  *w = gui(p)->width();
  *h = gui(p)->height();
  uiLog("gui.get_size -> 1 %ux%u", *w, *h);
  return true;
}
bool canResize(const clap_plugin*) {
  uiLog("gui.can_resize -> 1");
  return true;
}
bool getResizeHints(const clap_plugin*, clap_gui_resize_hints_t* hints) {
  *hints = {};
  hints->can_resize_horizontally = hints->can_resize_vertically = true;
  uiLog("gui.get_resize_hints -> 1 horizontal=1 vertical=1 preserve_aspect_ratio=0");
  return true;
}
bool adjustSize(const clap_plugin* p, uint32_t* w, uint32_t* h) {
  if (!gui(p)) {
    uiLog("gui.adjust_size -> 0 (no controller)");
    return false;
  }
  const uint32_t inW = *w, inH = *h;
  gui(p)->adjustSize(w, h);
  uiLog("gui.adjust_size in=%ux%u -> 1 out=%ux%u", inW, inH, *w, *h);
  return true;
}
bool setSize(const clap_plugin* p, uint32_t w, uint32_t h) {
  const bool r = gui(p) && gui(p)->setSize(w, h);
  uiLog("gui.set_size %ux%u -> %d", w, h, r ? 1 : 0);
  return r;
}
bool setParent(const clap_plugin* p, const clap_window* window) {
  if (window)
    uiLog("gui.set_parent api=%s handle=%p", window->api ? window->api : "(null)", window->ptr);
  else
    uiLog("gui.set_parent window=null");
  const bool r = gui(p) && gui(p)->setParent(window);
  uiLog("gui.set_parent %s-> %d", window ? "" : "window=null ", r ? 1 : 0);
  return r;
}
bool setTransient(const clap_plugin*, const clap_window* window) {
  uiLog("gui.set_transient window=%s -> 0 (embedded windows only)", window ? "given" : "null");
  return false;
}
void suggestTitle(const clap_plugin*, const char*) { uiLog("gui.suggest_title (ignored)"); }
bool show(const clap_plugin* p) {
  const bool r = gui(p) && gui(p)->show();
  uiLog("gui.show -> %d", r ? 1 : 0);
  return r;
}
bool hide(const clap_plugin* p) {
  const bool r = gui(p) && gui(p)->hide();
  uiLog("gui.hide -> %d", r ? 1 : 0);
  return r;
}

const clap_plugin_gui kGui = {isApiSupported, getPreferredApi, guiCreate, guiDestroy, setScale, getSize, canResize, getResizeHints, adjustSize, setSize, setParent, setTransient, suggestTitle, show, hide};
void onTimer(const clap_plugin* p, clap_id id) {
  if (gui(p)) gui(p)->onTimer(id);
}
const clap_plugin_timer_support kTimerSupport = {onTimer};
}  // namespace

const clap_plugin_gui* guiExtension() { return windowAvailable() ? &kGui : nullptr; }
const clap_plugin_timer_support* timerSupportExtension() { return windowAvailable() ? &kTimerSupport : nullptr; }

// A controller whenever the platform has windows, even if its backend cannot be made this time: it then says no to everything.
GuiController* createGui(const clap_plugin*, const clap_host* host, UiBridge* bridge) {
  return windowAvailable() ? new GuiController(host, bridge, makeWindowBackend()) : nullptr;
}
void destroyGui(GuiController* g) { delete g; }

}  // namespace otomancer
