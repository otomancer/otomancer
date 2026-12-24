#include "gui.h"

#include <algorithm>
#include <cstring>
#include <string>
#include <utility>

#include "gui_controller.h"
#include "plugin.h"

namespace otomancer {

namespace {
constexpr uint32_t kTimerMs = 16;  // the window and the instance talk this often
}  // namespace

GuiController::GuiController(const clap_host* host, UiBridge* bridge, std::unique_ptr<WindowBackend> backend)
    : host_(host), bridge_(bridge), backend_(std::move(backend)) {}

GuiController::~GuiController() { destroy(); }

bool GuiController::isApiSupported(const char* api, bool floating) const { return backend_ && !floating && api && std::strcmp(api, backend_->api()) == 0; }

bool GuiController::create(const char* api, bool floating) {
  if (!isApiSupported(api, floating)) return false;
  timers_ = static_cast<const clap_host_timer_support*>(host_ && host_->get_extension ? host_->get_extension(host_, CLAP_EXT_TIMER_SUPPORT) : nullptr);
  hostGui_ = static_cast<const clap_host_gui*>(host_ && host_->get_extension ? host_->get_extension(host_, CLAP_EXT_GUI) : nullptr);
  scale_ = sanitizedScale(backend_->scale());
  css_ = loadWindowSize();
  size_ = toPhysical(css_, scale_);  // the Plugin host asks the size before it gives us a parent
  resized_ = false;
  return timers_ && timers_->register_timer;  // without a timer the instance and the window could not talk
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
  if (!window || !timers_) return false;
  closeWindow();
  if (!backend_ || !backend_->attach(window, size_)) return false;
  open_ = true;
  if (timerId_ == CLAP_INVALID_ID) timers_->register_timer(host_, kTimerMs, &timerId_);
  return true;
}

bool GuiController::show() { return open_ && backend_->show(); }
bool GuiController::hide() { return open_ && backend_->hide(); }

bool GuiController::setSize(uint32_t w, uint32_t h) {
  resized({w, h});
  if (open_) backend_->setSize({w, h});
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
  const WindowStatus status = backend_->pump(*this);
  if (status == WindowStatus::Gone) {  // the window went away on its own: it stays empty
    closeWindow();
    return;
  }
  if (status == WindowStatus::Unreachable) return;  // dealt with at the end
  for (const std::string& line : bridge_->poll()) backend_->toPage(line);
  backend_->flush();
}

void GuiController::fromPage(std::string_view line) { bridge_->fromUi(line); }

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
  if (open_) bridge_->closed();
  open_ = false;
  if (backend_) backend_->detach();
}

// --- the CLAP extensions, over the controller of the instance ---
namespace {
GuiController* gui(const clap_plugin* p) { return guiOf(p); }

bool isApiSupported(const clap_plugin* p, const char* api, bool floating) { return gui(p) && gui(p)->isApiSupported(api, floating); }
bool getPreferredApi(const clap_plugin* p, const char** api, bool* floating) {
  if (!gui(p) || !gui(p)->api()) return false;
  *api = gui(p)->api();
  *floating = false;
  return true;
}
bool guiCreate(const clap_plugin* p, const char* api, bool floating) { return gui(p) && gui(p)->create(api, floating); }
void guiDestroy(const clap_plugin* p) {
  if (gui(p)) gui(p)->destroy();
}
bool setScale(const clap_plugin*, double) { return false; }
bool getSize(const clap_plugin* p, uint32_t* w, uint32_t* h) {
  if (!gui(p)) return false;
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
  if (!gui(p)) return false;
  gui(p)->adjustSize(w, h);
  return true;
}
bool setSize(const clap_plugin* p, uint32_t w, uint32_t h) { return gui(p) && gui(p)->setSize(w, h); }
bool setParent(const clap_plugin* p, const clap_window* window) { return gui(p) && gui(p)->setParent(window); }
bool setTransient(const clap_plugin*, const clap_window*) { return false; }
void suggestTitle(const clap_plugin*, const char*) {}
bool show(const clap_plugin* p) { return gui(p) && gui(p)->show(); }
bool hide(const clap_plugin* p) { return gui(p) && gui(p)->hide(); }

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
