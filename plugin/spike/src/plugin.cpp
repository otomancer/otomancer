// Throwaway spike for issue #1, second version. The first one ran the webview in the host's
// process and froze Reaper (it already runs GDK in-process, so the two share one GDK display).
// Now the window is a child process (otomancer-choc-spike-helper, next to this .clap) with its
// own GTK and choc webview. This plugin links no GTK: it spawns the helper with the host's X11
// window id (the helper reparents itself into it) and talks to it over a pipe.
// A log goes to /tmp/otomancer-spike.log (the host's stdout is hard to find).
#include <clap/clap.h>

#include <dlfcn.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>

extern char** environ;

static void spikeLog (const char* fmt, ...)
{
    static FILE* f = std::fopen ("/tmp/otomancer-spike.log", "a");
    if (! f) return;
    std::fprintf (f, "[%ld pid=%d] ", (long) std::time (nullptr), (int) getpid());
    va_list ap; va_start (ap, fmt); std::vfprintf (f, fmt, ap); va_end (ap);
    std::fputc ('\n', f); std::fflush (f);
}

static std::string helperPath()
{
    Dl_info info {};
    dladdr ((void*) &helperPath, &info);
    std::string p = info.dli_fname ? info.dli_fname : "";
    return p.substr (0, p.find_last_of ('/') + 1) + "otomancer-choc-spike-helper";
}

namespace
{
struct Spike
{
    clap_plugin_t plugin {};
    const clap_host_t* host = nullptr;
    pid_t child = -1;
    int toChild = -1;
    uint32_t width = 640, height = 420;
};

void send (Spike& s, const char* fmt, ...)
{
    if (s.toChild < 0) return;
    char buf[64]; va_list ap; va_start (ap, fmt); int n = std::vsnprintf (buf, sizeof buf, fmt, ap); va_end (ap);
    if (write (s.toChild, buf, (size_t) n) < 0) spikeLog ("write to helper failed");
}

Spike& self (const clap_plugin_t* p) { return *static_cast<Spike*> (p->plugin_data); }

// ---- the GUI ---------------------------------------------------------------------------

bool guiIsApiSupported (const clap_plugin_t*, const char* api, bool floating)
{
    return ! floating && std::strcmp (api, CLAP_WINDOW_API_X11) == 0;
}

bool guiGetPreferredApi (const clap_plugin_t*, const char** api, bool* floating)
{
    *api = CLAP_WINDOW_API_X11; *floating = false; return true;
}

bool guiCreate (const clap_plugin_t*, const char* api, bool floating)
{
    spikeLog ("gui.create api=%s floating=%d", api ? api : "(null)", (int) floating);
    return ! floating && api && std::strcmp (api, CLAP_WINDOW_API_X11) == 0;
}

void stopChild (Spike& s)
{
    if (s.toChild >= 0) { close (s.toChild); s.toChild = -1; }   // EOF makes the helper quit
    if (s.child > 0)
    {
        for (int i = 0; i < 100; ++i)
            if (waitpid (s.child, nullptr, WNOHANG) != 0) { s.child = -1; break; }
            else usleep (10000);
        if (s.child > 0) { kill (s.child, SIGKILL); waitpid (s.child, nullptr, 0); s.child = -1; }
    }
}

void guiDestroy (const clap_plugin_t* p)
{
    spikeLog ("gui.destroy");
    stopChild (self (p));
}

bool guiSetScale (const clap_plugin_t*, double) { return false; }

bool guiGetSize (const clap_plugin_t* p, uint32_t* w, uint32_t* h)
{
    *w = self (p).width; *h = self (p).height; return true;
}

bool guiCanResize (const clap_plugin_t*) { spikeLog ("gui.can_resize -> true"); return true; }

bool guiGetResizeHints (const clap_plugin_t*, clap_gui_resize_hints_t* h)
{
    spikeLog ("gui.get_resize_hints -> resizable both ways");
    *h = {}; h->can_resize_horizontally = true; h->can_resize_vertically = true; return true;
}

bool guiAdjustSize (const clap_plugin_t*, uint32_t* w, uint32_t* h)
{
    spikeLog ("gui.adjust_size %u %u", *w, *h);
    if (*w < 320) *w = 320;
    if (*h < 200) *h = 200;
    return true;
}

bool guiSetSize (const clap_plugin_t* p, uint32_t w, uint32_t h)
{
    auto& s = self (p);
    spikeLog ("gui.set_size %u %u", w, h);
    s.width = w; s.height = h;
    send (s, "size %u %u\n", w, h);
    return true;
}

bool guiSetParent (const clap_plugin_t* p, const clap_window_t* window)
{
    auto& s = self (p);
    spikeLog ("gui.set_parent x11=0x%lx", (unsigned long) window->x11);
    stopChild (s);
    int fds[2];
    if (pipe (fds) != 0) return false;
    posix_spawn_file_actions_t fa; posix_spawn_file_actions_init (&fa);
    posix_spawn_file_actions_adddup2 (&fa, fds[0], 0);
    posix_spawn_file_actions_addclose (&fa, fds[1]);
    const auto path = helperPath();
    char xid[32], w[16], h[16];
    std::snprintf (xid, sizeof xid, "0x%lx", (unsigned long) window->x11);
    std::snprintf (w, sizeof w, "%u", s.width); std::snprintf (h, sizeof h, "%u", s.height);
    char* argv[] = { (char*) path.c_str(), xid, w, h, nullptr };
    int rc = posix_spawn (&s.child, path.c_str(), &fa, nullptr, argv, environ);
    posix_spawn_file_actions_destroy (&fa);
    close (fds[0]);
    if (rc != 0) { spikeLog ("spawn %s failed: %d", path.c_str(), rc); close (fds[1]); return false; }
    s.toChild = fds[1];
    signal (SIGPIPE, SIG_IGN);
    spikeLog ("spawned helper pid=%d (%s)", (int) s.child, path.c_str());
    return true;
}

bool guiSetTransient (const clap_plugin_t*, const clap_window_t*) { return false; }
void guiSuggestTitle (const clap_plugin_t*, const char*) {}

bool guiShow (const clap_plugin_t* p)
{
    spikeLog ("gui.show");
    send (self (p), "show\n");
    return true;
}

bool guiHide (const clap_plugin_t* p)
{
    spikeLog ("gui.hide");
    send (self (p), "hide\n");
    return true;
}

const clap_plugin_gui_t guiExt = {
    guiIsApiSupported, guiGetPreferredApi, guiCreate, guiDestroy, guiSetScale, guiGetSize,
    guiCanResize, guiGetResizeHints, guiAdjustSize, guiSetSize, guiSetParent, guiSetTransient,
    guiSuggestTitle, guiShow, guiHide
};

// ---- ports (an instrument: notes in, stereo out; the audio is silent) --------------------

uint32_t audioPortsCount (const clap_plugin_t*, bool isInput) { return isInput ? 0 : 1; }
bool audioPortsGet (const clap_plugin_t*, uint32_t index, bool isInput, clap_audio_port_info_t* info)
{
    if (isInput || index != 0) return false;
    info->id = 0;
    std::strncpy (info->name, "Main", sizeof info->name);
    info->flags = CLAP_AUDIO_PORT_IS_MAIN;
    info->channel_count = 2;
    info->port_type = CLAP_PORT_STEREO;
    info->in_place_pair = CLAP_INVALID_ID;
    return true;
}
const clap_plugin_audio_ports_t audioPortsExt = { audioPortsCount, audioPortsGet };

uint32_t notePortsCount (const clap_plugin_t*, bool isInput) { return isInput ? 1 : 0; }
bool notePortsGet (const clap_plugin_t*, uint32_t index, bool isInput, clap_note_port_info_t* info)
{
    if (! isInput || index != 0) return false;
    info->id = 0;
    info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
    info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
    std::strncpy (info->name, "Notes", sizeof info->name);
    return true;
}
const clap_plugin_note_ports_t notePortsExt = { notePortsCount, notePortsGet };

// ---- plugin ------------------------------------------------------------------------------

bool pluginInit (const clap_plugin_t*)
{
    spikeLog ("plugin.init");
    return true;
}

void pluginDestroy (const clap_plugin_t* p)
{
    auto& s = self (p);
    spikeLog ("plugin.destroy");
    guiDestroy (p);
    delete &s;
}

bool pluginActivate (const clap_plugin_t*, double, uint32_t, uint32_t) { return true; }
void pluginDeactivate (const clap_plugin_t*) {}
bool pluginStartProcessing (const clap_plugin_t*) { return true; }
void pluginStopProcessing (const clap_plugin_t*) {}
void pluginReset (const clap_plugin_t*) {}

clap_process_status pluginProcess (const clap_plugin_t*, const clap_process_t* proc)
{
    for (uint32_t o = 0; o < proc->audio_outputs_count; ++o)
        for (uint32_t c = 0; c < proc->audio_outputs[o].channel_count; ++c)
            std::memset (proc->audio_outputs[o].data32[c], 0, sizeof (float) * proc->frames_count);
    return CLAP_PROCESS_CONTINUE;
}

const void* pluginGetExtension (const clap_plugin_t*, const char* id)
{
    if (! std::strcmp (id, CLAP_EXT_GUI)) return &guiExt;
    if (! std::strcmp (id, CLAP_EXT_AUDIO_PORTS)) return &audioPortsExt;
    if (! std::strcmp (id, CLAP_EXT_NOTE_PORTS)) return &notePortsExt;
    return nullptr;
}

void pluginOnMainThread (const clap_plugin_t*) {}

const char* const features[] = { CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER,
                                 CLAP_PLUGIN_FEATURE_STEREO, nullptr };

// A throwaway id: the permanent one (app.otomancer.otomancer) is reserved for the real Plugin.
const clap_plugin_descriptor_t descriptor = {
    CLAP_VERSION, "app.otomancer.spike-choc", "Otomancer choc spike", "Otomancer",
    "https://otomancer.app", "", "", "0.0.0", "Throwaway spike: choc webview in a CLAP", features
};

const clap_plugin_t* createPlugin (const clap_host_t* host)
{
    auto* s = new Spike;
    s->host = host;
    s->plugin = { &descriptor, s, pluginInit, pluginDestroy, pluginActivate, pluginDeactivate,
                  pluginStartProcessing, pluginStopProcessing, pluginReset, pluginProcess,
                  pluginGetExtension, pluginOnMainThread };
    return &s->plugin;
}

uint32_t factoryCount (const clap_plugin_factory_t*) { return 1; }
const clap_plugin_descriptor_t* factoryDescriptor (const clap_plugin_factory_t*, uint32_t i) { return i == 0 ? &descriptor : nullptr; }
const clap_plugin_t* factoryCreate (const clap_plugin_factory_t*, const clap_host_t* host, const char* id)
{
    return std::strcmp (id, descriptor.id) == 0 ? createPlugin (host) : nullptr;
}
const clap_plugin_factory_t factory = { factoryCount, factoryDescriptor, factoryCreate };
}

extern "C" CLAP_EXPORT const clap_plugin_entry_t clap_entry = {
    CLAP_VERSION,
    [] (const char*) { spikeLog ("entry.init"); return true; },
    [] () { spikeLog ("entry.deinit"); },
    [] (const char* id) -> const void* { return std::strcmp (id, CLAP_PLUGIN_FACTORY_ID) == 0 ? &factory : nullptr; }
};
