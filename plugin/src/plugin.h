// The Plugin's CLAP entry points, in a static library: the .clap and (through clap-wrapper) the .vst3 export them with
// plugin/src/entry.cpp, and the tests call them directly.
#pragma once
#include <clap/clap.h>

#include "instrument.h"

namespace otomancer {

// The identity of the Plugin is permanent (docs/adr/0006-plugin-scope-and-identity.md): saved projects store it.
inline constexpr const char* kPluginId = "app.otomancer.otomancer";
inline constexpr const char* kVendor = "Otomancer";

// Test access to the Instrument behind a plugin created by this library (nullptr for a foreign plugin).
Instrument* instrumentOf(const clap_plugin* plugin);

}  // namespace otomancer

extern "C" {
bool otomancer_entry_init(const char* pluginPath);
void otomancer_entry_deinit(void);
const void* otomancer_entry_get_factory(const char* factoryId);
}
