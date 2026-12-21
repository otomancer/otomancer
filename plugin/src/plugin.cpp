// The CLAP plugin: an instrument with one stereo output and one note input, no parameters and no GUI (stage 0, walking skeleton).
#include "plugin.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#ifndef OTOMANCER_VERSION
#define OTOMANCER_VERSION "1.0.0"
#endif

namespace otomancer {
namespace {

const char* const kFeatures[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, CLAP_PLUGIN_FEATURE_STEREO, nullptr};

const clap_plugin_descriptor kDescriptor = {
    CLAP_VERSION,
    kPluginId,
    "Otomancer",
    kVendor,
    "https://otomancer.app",
    "https://otomancer.app",
    "https://otomancer.app",
    OTOMANCER_VERSION,
    "A synthesizer whose sound is generated from a description",
    kFeatures,
};

struct Plugin {
  clap_plugin plugin;
  Instrument* instrument;
  bool active;
  double sampleRate;
  double beat;  // own beat count, carried forward while the host gives a tempo but no beat position
};

Plugin* self(const clap_plugin* p) { return static_cast<Plugin*>(p->plugin_data); }

// --- audio ports ---
uint32_t audioPortsCount(const clap_plugin*, bool isInput) { return isInput ? 0 : 1; }
bool audioPortsGet(const clap_plugin*, uint32_t index, bool isInput, clap_audio_port_info* info) {
  if (isInput || index != 0) return false;
  info->id = 0;
  std::strncpy(info->name, "Main", sizeof(info->name));
  info->flags = CLAP_AUDIO_PORT_IS_MAIN;
  info->channel_count = 2;
  info->port_type = CLAP_PORT_STEREO;
  info->in_place_pair = CLAP_INVALID_ID;
  return true;
}
const clap_plugin_audio_ports kAudioPorts = {audioPortsCount, audioPortsGet};

// --- note ports: CLAP notes and MIDI (bend, mod wheel and sustain arrive as MIDI, also through the VST3 wrapper) ---
uint32_t notePortsCount(const clap_plugin*, bool isInput) { return isInput ? 1 : 0; }
bool notePortsGet(const clap_plugin*, uint32_t index, bool isInput, clap_note_port_info* info) {
  if (!isInput || index != 0) return false;
  info->id = 0;
  info->supported_dialects = CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI;
  info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
  std::strncpy(info->name, "Notes", sizeof(info->name));
  return true;
}
const clap_plugin_note_ports kNotePorts = {notePortsCount, notePortsGet};

// --- plugin ---
bool init(const clap_plugin*) { return true; }

void destroy(const clap_plugin* p) {
  Plugin* s = self(p);
  delete s->instrument;
  delete s;
}

bool activate(const clap_plugin* p, double sampleRate, uint32_t, uint32_t) {
  Plugin* s = self(p);
  if (!s->instrument->activate(sampleRate)) return false;
  s->sampleRate = sampleRate;
  s->beat = 0.0;
  s->active = true;
  return true;
}

void deactivate(const clap_plugin* p) { self(p)->active = false; }

bool startProcessing(const clap_plugin*) { return true; }
void stopProcessing(const clap_plugin*) {}
void reset(const clap_plugin* p) { self(p)->instrument->reset(); }

// The Plugin host's clock for this block. The host's tempo and beat position replace the Patch's tempo; without them the
// Instrument runs on its own.
void applyTransport(Plugin* s, const clap_event_transport* t, uint32_t frames) {
  if (!t || !(t->flags & CLAP_TRANSPORT_HAS_TEMPO) || !(t->tempo > 0.0)) {
    s->instrument->useInternalClock();
    return;
  }
  const bool playing = (t->flags & CLAP_TRANSPORT_IS_PLAYING) != 0;
  double beat = s->beat;
  if (t->flags & CLAP_TRANSPORT_HAS_BEATS_TIMELINE) beat = static_cast<double>(t->song_pos_beats) / static_cast<double>(CLAP_BEATTIME_FACTOR);
  s->instrument->setClock(t->tempo, beat, playing);
  s->beat = beat + (playing ? frames * t->tempo / 60.0 / s->sampleRate : 0.0);
}

void handleEvent(Plugin* s, const clap_event_header* h) {
  if (h->space_id != CLAP_CORE_EVENT_SPACE_ID) return;
  switch (h->type) {
    case CLAP_EVENT_NOTE_ON: {
      const auto* e = reinterpret_cast<const clap_event_note*>(h);
      s->instrument->noteOn(e->key, std::clamp(static_cast<int>(std::lround(e->velocity * 127.0)), 1, 127));
      break;
    }
    case CLAP_EVENT_NOTE_OFF:
    case CLAP_EVENT_NOTE_CHOKE: {
      const int key = reinterpret_cast<const clap_event_note*>(h)->key;
      if (key < 0) s->instrument->allNotesOff();  // CLAP's wildcard: every key
      else s->instrument->noteOff(key);
      break;
    }
    case CLAP_EVENT_MIDI: {
      const auto* e = reinterpret_cast<const clap_event_midi*>(h);
      s->instrument->midi(e->data[0], e->data[1], e->data[2]);
      break;
    }
    default: break;
  }
}

clap_process_status process(const clap_plugin* p, const clap_process* proc) {
  Plugin* s = self(p);
  const uint32_t frames = proc->frames_count;
  if (!s->active || proc->audio_outputs_count < 1 || proc->audio_outputs[0].channel_count < 2 || !proc->audio_outputs[0].data32)
    return CLAP_PROCESS_ERROR;
  float* left = proc->audio_outputs[0].data32[0];
  float* right = proc->audio_outputs[0].data32[1];

  applyTransport(s, proc->transport, frames);

  const uint32_t eventCount = proc->in_events ? proc->in_events->size(proc->in_events) : 0;
  uint32_t done = 0;
  for (uint32_t i = 0; i < eventCount; ++i) {
    const clap_event_header* h = proc->in_events->get(proc->in_events, i);
    const uint32_t at = std::min(h->time, frames);
    if (at > done) {
      s->instrument->render(left + done, right + done, static_cast<int>(at - done));
      done = at;
    }
    handleEvent(s, h);
  }
  if (frames > done) s->instrument->render(left + done, right + done, static_cast<int>(frames - done));
  return CLAP_PROCESS_CONTINUE;
}

const void* getExtension(const clap_plugin*, const char* id) {
  if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &kAudioPorts;
  if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) return &kNotePorts;
  return nullptr;
}

void onMainThread(const clap_plugin*) {}

const clap_plugin* createPlugin(const clap_host*) {
  Plugin* s = new Plugin{};
  s->plugin = {&kDescriptor, s, init, destroy, activate, deactivate, startProcessing, stopProcessing, reset, process, getExtension, onMainThread};
  s->instrument = new Instrument();
  return &s->plugin;
}

// --- factory ---
uint32_t factoryCount(const clap_plugin_factory*) { return 1; }
const clap_plugin_descriptor* factoryDescriptor(const clap_plugin_factory*, uint32_t index) { return index == 0 ? &kDescriptor : nullptr; }
const clap_plugin* factoryCreate(const clap_plugin_factory*, const clap_host* host, const char* id) {
  if (!host || !id || std::strcmp(id, kPluginId) != 0) return nullptr;
  if (!clap_version_is_compatible(host->clap_version)) return nullptr;
  return createPlugin(host);
}
const clap_plugin_factory kFactory = {factoryCount, factoryDescriptor, factoryCreate};

}  // namespace

Instrument* instrumentOf(const clap_plugin* plugin) {
  return plugin && plugin->desc == &kDescriptor ? self(plugin)->instrument : nullptr;
}

}  // namespace otomancer

extern "C" {
bool otomancer_entry_init(const char*) { return true; }
void otomancer_entry_deinit(void) {}
const void* otomancer_entry_get_factory(const char* factoryId) {
  return factoryId && !std::strcmp(factoryId, CLAP_PLUGIN_FACTORY_ID) ? &otomancer::kFactory : nullptr;
}
}
