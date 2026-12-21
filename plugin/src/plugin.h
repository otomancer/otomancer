// The Plugin's CLAP entry points, in a static library: the .clap and (through clap-wrapper) the .vst3 export them with
// plugin/src/entry.cpp, and the tests call them directly.
#pragma once
#include <clap/clap.h>

#include "instrument.h"
#include "ui_bridge.h"

namespace otomancer {

// The identity of the Plugin is permanent (docs/adr/0006-plugin-scope-and-identity.md): saved projects store it.
inline constexpr const char* kPluginId = "app.otomancer.otomancer";
inline constexpr const char* kVendor = "Otomancer";

// Main thread. The current Patch's Macro names, shown by hosts that can rename a parameter; a null or empty name, or a host that
// cannot rename, leaves "Macro 1" to "Macro 4".
void setMacroNames(const clap_plugin* plugin, const char* const names[4]);

// The window's side of an instance (docs/plugin-window.md), for the GUI code and the tests (nullptr for a foreign plugin).
UiBridge* uiBridgeOf(const clap_plugin* plugin);

// Test access to the Instrument behind a plugin created by this library (nullptr for a foreign plugin).
Instrument* instrumentOf(const clap_plugin* plugin);

}  // namespace otomancer

extern "C" {
bool otomancer_entry_init(const char* pluginPath);
void otomancer_entry_deinit(void);
const void* otomancer_entry_get_factory(const char* factoryId);
}
