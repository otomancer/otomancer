// The exported CLAP entry; the implementation is in the static library.
#include <clap/clap.h>

extern "C" {
bool spike_entry_init(const char* pluginPath);
void spike_entry_deinit(void);
const void* spike_entry_get_factory(const char* factoryId);

CLAP_EXPORT extern const clap_plugin_entry clap_entry = {CLAP_VERSION, spike_entry_init, spike_entry_deinit, spike_entry_get_factory};
}
