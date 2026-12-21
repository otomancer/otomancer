// The exported CLAP entry; the implementation is in the static library otomancer_plugin_impl.
#include <clap/clap.h>

#include "plugin.h"

extern "C" {
#ifdef __GNUC__
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wattributes"
#endif
CLAP_EXPORT extern const clap_plugin_entry clap_entry = {CLAP_VERSION, otomancer_entry_init, otomancer_entry_deinit,
                                                         otomancer_entry_get_factory};
#ifdef __GNUC__
#pragma GCC diagnostic pop
#endif
}
