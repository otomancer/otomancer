// The Plugin's window (docs/plugin-window.md, ADR 0006): the CLAP gui and timer-support extensions over a platform's WindowBackend
// (window_backend.h). Where the platform has none yet the extensions are absent.
#pragma once
#include <clap/clap.h>

#include "ui_bridge.h"

namespace otomancer {

class GuiController;

// The window of a plugin created by this library, or nullptr. Defined in plugin.cpp.
GuiController* guiOf(const clap_plugin* plugin);

// nullptr where the platform has no window.
const clap_plugin_gui* guiExtension();
const clap_plugin_timer_support* timerSupportExtension();

// One per instance, nullptr where the platform has no window. Everything runs on the main thread.
GuiController* createGui(const clap_plugin* plugin, const clap_host* host, UiBridge* bridge);
void destroyGui(GuiController* gui);

}  // namespace otomancer
