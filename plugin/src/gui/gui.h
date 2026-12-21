// The Plugin's window (docs/plugin-window.md, ADR 0006): the CLAP gui and timer-support extensions over a helper process that holds
// the webview. Linux (X11) only for now; elsewhere the Plugin has no window and the extensions are absent.
#pragma once
#include <clap/clap.h>

#include <string>

#include "ui_bridge.h"

namespace otomancer {

class GuiController;

// The window of a plugin created by this library, or nullptr. Defined in plugin.cpp.
GuiController* guiOf(const clap_plugin* plugin);

// nullptr where the platform has no window.
const clap_plugin_gui* guiExtension();
const clap_plugin_timer_support* timerSupportExtension();

// One per instance. Everything runs on the main thread.
GuiController* createGui(const clap_plugin* plugin, const clap_host* host, UiBridge* bridge);
void destroyGui(GuiController* gui);

// The helper process is the executable `otomancer-ui-helper` next to the module that holds this code, unless
// OTOMANCER_UI_HELPER names another (tests).
std::string helperPath();

}  // namespace otomancer
