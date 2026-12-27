// The CLAP plugin: an instrument with one stereo output, one note input, six host parameters and, on Linux, a window (docs/plugin-window.md).
#include "plugin.h"

#include "factory_presets.h"
#include "gui/gui.h"
#include "ui_log.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <string>
#include <vector>
#include <cstdio>
#include <cstdlib>
#include <cstring>

#ifndef OTOMANCER_VERSION
#define OTOMANCER_VERSION "1.2.0"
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

constexpr uint32_t kControllerParams = kParamMorphPosition + 1;  // the parameters a MIDI CC can move: Macros and Morph position
constexpr double kGestureTailSeconds = 0.3;  // a controller move stays one gesture until the CC has been still this long

struct Plugin {
  clap_plugin plugin;
  const clap_host* host;
  const clap_host_params* hostParams;  // null when the host cannot be told that a parameter changed
  char macroNames[4][CLAP_NAME_SIZE];
  Instrument* instrument;
  UiBridge* bridge;                    // the window's messages (docs/plugin-window.md)
  GuiController* gui;                  // the window (null where the platform has none)
  uint64_t clock;                      // frames processed, for the gestures
  bool gestureOpen[kControllerParams];
  uint64_t lastMove[kControllerParams];
  bool uiHolds[kControllerParams];      // the open gesture is the window's: it ends on release, not by stillness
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

// --- parameters (ids: ParamId in instrument.h; the table is documented in docs/plugin-parameters.md) ---
struct ParamDef {
  const char* name;
  const char* module;
  double min, max, def;
};
const ParamDef kParamDefs[kParamCount] = {
    {"Macro 1", "Macros", 0.0, 1.0, 0.0},       {"Macro 2", "Macros", 0.0, 1.0, 0.0}, {"Macro 3", "Macros", 0.0, 1.0, 0.0},
    {"Macro 4", "Macros", 0.0, 1.0, 0.0},       {"Morph position", "Morph", 0.0, 1.0, 0.0},
    {"Output volume", "Output", -60.0, 6.0, 0.0},
};

uint32_t paramsCount(const clap_plugin*) { return kParamCount; }
bool paramsGetInfo(const clap_plugin* p, uint32_t index, clap_param_info* info) {
  if (index >= kParamCount) return false;
  const ParamDef& d = kParamDefs[index];
  *info = {};
  info->id = index;
  info->flags = CLAP_PARAM_IS_AUTOMATABLE;
  std::strncpy(info->name, index <= kParamMacro4 ? self(p)->macroNames[index] : d.name, sizeof(info->name) - 1);
  std::strncpy(info->module, d.module, sizeof(info->module) - 1);
  info->min_value = d.min;
  info->max_value = d.max;
  info->default_value = d.def;
  return true;
}
bool paramsGetValue(const clap_plugin* p, clap_id id, double* value) {
  if (id >= kParamCount) return false;
  *value = self(p)->instrument->param(id);
  return true;
}
bool paramsValueToText(const clap_plugin*, clap_id id, double value, char* out, uint32_t size) {
  if (id >= kParamCount) return false;
  if (id == kParamOutputVolume) {
    if (value <= kParamDefs[id].min) std::snprintf(out, size, "-inf dB");
    else std::snprintf(out, size, "%.1f dB", value);
  } else {
    std::snprintf(out, size, "%.0f %%", value * 100.0);
  }
  return true;
}
bool paramsTextToValue(const clap_plugin*, clap_id id, const char* text, double* value) {
  if (id >= kParamCount || !text) return false;
  const ParamDef& d = kParamDefs[id];
  if (id == kParamOutputVolume && !std::strncmp(text, "-inf", 4)) {
    *value = d.min;
    return true;
  }
  char* end = nullptr;
  double v = std::strtod(text, &end);
  if (end == text || !std::isfinite(v)) return false;
  if (id != kParamOutputVolume) {
    while (*end == ' ') ++end;
    if (*end == '%') v /= 100.0;
  }
  *value = std::clamp(v, d.min, d.max);
  return true;
}

// Sends the host what a controller did, so that a DAW whose automation is writing records it. One gesture spans a run of CC
// moves; it closes once the controller has been still for kGestureTailSeconds, at the next process call (a host that stops
// calling process() leaves it open: instruments are processed continuously by every host we know).
bool pushOut(const clap_output_events* out, const clap_event_header* h) { return out && out->try_push(out, h); }
bool pushParam(const clap_output_events* out, uint16_t type, uint32_t time, clap_id id, double value) {
  if (type == CLAP_EVENT_PARAM_VALUE) {
    clap_event_param_value e = {};
    e.header = {sizeof(e), time, CLAP_CORE_EVENT_SPACE_ID, type, 0};
    e.param_id = id;
    e.note_id = e.port_index = e.channel = e.key = -1;
    e.value = value;
    return pushOut(out, &e.header);
  } else {
    clap_event_param_gesture e = {};
    e.header = {sizeof(e), time, CLAP_CORE_EVENT_SPACE_ID, type, 0};
    e.param_id = id;
    return pushOut(out, &e.header);
  }
}
void closeStillGestures(Plugin* s, const clap_output_events* out) {
  const uint64_t tail = static_cast<uint64_t>(kGestureTailSeconds * s->sampleRate);
  for (uint32_t id = 0; id < kControllerParams; ++id) {
    if (!s->gestureOpen[id] || s->uiHolds[id] || s->clock - s->lastMove[id] < tail) continue;
    s->gestureOpen[id] = false;
    pushParam(out, CLAP_EVENT_PARAM_GESTURE_END, 0, id, 0.0);
  }
}

// What the window moved, as the Plugin host must hear it: a gesture that begins with the first move and ends when the window says the
// control was let go (or the window closes).
struct UiMoves {
  Plugin* s;
  const clap_output_events* out;
};
void uiParamMoved(void* context, uint32_t id, double value) {
  const UiMoves* m = static_cast<const UiMoves*>(context);
  Plugin* s = m->s;
  if (id >= kControllerParams) return;
  if (!s->gestureOpen[id]) s->gestureOpen[id] = pushParam(m->out, CLAP_EVENT_PARAM_GESTURE_BEGIN, 0, id, 0.0);
  s->uiHolds[id] = true;
  pushParam(m->out, CLAP_EVENT_PARAM_VALUE, 0, id, value);
}

void uiReleased(void* context) {
  const UiMoves* m = static_cast<const UiMoves*>(context);
  for (uint32_t id = 0; id < kControllerParams; ++id) {
    if (!m->s->gestureOpen[id] || !m->s->uiHolds[id]) continue;
    m->s->gestureOpen[id] = m->s->uiHolds[id] = false;
    pushParam(m->out, CLAP_EVENT_PARAM_GESTURE_END, 0, id, 0.0);
  }
}

// Parameter changes while the Plugin is not processing; the host calls this on the main thread, with no audio.
void paramsFlush(const clap_plugin* p, const clap_input_events* in, const clap_output_events* out) {
  Plugin* s = self(p);
  s->instrument->applyPendingState();
  UiMoves moves{s, out};
  s->bridge->drain(uiParamMoved, uiReleased, &moves);
  for (uint32_t id = 0; id < kControllerParams; ++id)  // not processing: nothing would close a CC's gesture later
    if (s->gestureOpen[id] && !s->uiHolds[id]) {
      s->gestureOpen[id] = false;
      pushParam(out, CLAP_EVENT_PARAM_GESTURE_END, 0, id, 0.0);
    }
  const uint32_t n = in ? in->size(in) : 0;
  for (uint32_t i = 0; i < n; ++i) {
    const clap_event_header* h = in->get(in, i);
    if (h->space_id == CLAP_CORE_EVENT_SPACE_ID && h->type == CLAP_EVENT_PARAM_VALUE) {
      const auto* e = reinterpret_cast<const clap_event_param_value*>(h);
      s->instrument->setParam(e->param_id, e->value);
    }
  }
}

const clap_plugin_params kParams = {paramsCount, paramsGetInfo, paramsGetValue, paramsValueToText, paramsTextToValue, paramsFlush};

// --- state: the Instrument's bytes (docs/plugin-state.md) ---
// The host may hand over or take the bytes in pieces: read until the stream ends, write until everything is taken.
constexpr size_t kMaxStateBytes = 64u << 20;
bool stateSave(const clap_plugin* p, const clap_ostream* stream) {
  const std::vector<uint8_t> bytes = self(p)->instrument->saveState();
  size_t done = 0;
  while (done < bytes.size()) {
    const int64_t n = stream->write(stream, bytes.data() + done, bytes.size() - done);
    if (n <= 0) return false;
    done += static_cast<size_t>(n);
  }
  return true;
}
bool stateLoad(const clap_plugin* p, const clap_istream* stream) {
  Plugin* s = self(p);
  std::vector<uint8_t> bytes;
  uint8_t chunk[4096];
  for (;;) {
    const int64_t n = stream->read(stream, chunk, sizeof(chunk));
    if (n < 0) return false;
    if (n == 0) break;
    if (static_cast<size_t>(n) > sizeof(chunk)) return false;  // a stream may not return more than was asked
    bytes.insert(bytes.end(), chunk, chunk + n);
    if (bytes.size() > kMaxStateBytes) return false;
  }
  if (!s->instrument->loadState(bytes.data(), bytes.size())) return false;
  const std::string names[4] = {s->instrument->macroName(0), s->instrument->macroName(1), s->instrument->macroName(2), s->instrument->macroName(3)};
  const char* const raw[4] = {names[0].c_str(), names[1].c_str(), names[2].c_str(), names[3].c_str()};
  setMacroNames(p, raw);
  if (s->hostParams) s->hostParams->rescan(s->host, CLAP_PARAM_RESCAN_VALUES);  // the parameter values moved with the state
  return true;
}
const clap_plugin_state kState = {stateSave, stateLoad};

// --- presets: the Factory Patches in the host's preset browser (docs/plugin-presets.md) ---
// Discovery: one provider with one location, inside the Plugin itself (no folder on disk, so the User Library is never listed).
// Loading: the host hands back the load key it was given and the Plugin takes the preset's Patch A and Macro positions.
constexpr const char* kProviderId = "app.otomancer.otomancer.factory";
constexpr const char* kSoundpackId = "factory";

const clap_preset_discovery_provider_descriptor kProviderDescriptor = {CLAP_VERSION, kProviderId, "Otomancer Factory Patches", kVendor};

struct Provider {
  clap_preset_discovery_provider provider;
  const clap_preset_discovery_indexer* indexer;
};

bool providerInit(const clap_preset_discovery_provider* p) {
  const clap_preset_discovery_indexer* indexer = static_cast<const Provider*>(p->provider_data)->indexer;
  const clap_preset_discovery_soundpack pack = {CLAP_PRESET_DISCOVERY_IS_FACTORY_CONTENT, kSoundpackId, "Factory Patches",
                                                "The Factory Patches that ship with Otomancer", "https://otomancer.app", kVendor, nullptr,
                                                CLAP_TIMESTAMP_UNKNOWN};
  const clap_preset_discovery_location location = {CLAP_PRESET_DISCOVERY_IS_FACTORY_CONTENT, "Factory Patches", CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN, nullptr};
  return indexer->declare_soundpack(indexer, &pack) && indexer->declare_location(indexer, &location);
}
void providerDestroy(const clap_preset_discovery_provider* p) { delete static_cast<Provider*>(p->provider_data); }
bool providerGetMetadata(const clap_preset_discovery_provider*, uint32_t kind, const char* location, const clap_preset_discovery_metadata_receiver* r) {
  if (kind != CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN || location) return false;
  const clap_universal_plugin_id id = {"clap", kPluginId};
  size_t count = 0;
  const FactoryPreset* presets = factoryPresets(&count);
  for (size_t i = 0; i < count; ++i) {
    if (!r->begin_preset(r, presets[i].name, presets[i].loadKey)) return false;
    r->add_plugin_id(r, &id);
    r->set_soundpack_id(r, kSoundpackId);
    r->set_flags(r, CLAP_PRESET_DISCOVERY_IS_FACTORY_CONTENT);
    r->add_creator(r, kVendor);
  }
  return true;
}
const void* providerGetExtension(const clap_preset_discovery_provider*, const char*) { return nullptr; }

uint32_t discoveryCount(const clap_preset_discovery_factory*) { return 1; }
const clap_preset_discovery_provider_descriptor* discoveryDescriptor(const clap_preset_discovery_factory*, uint32_t index) {
  return index == 0 ? &kProviderDescriptor : nullptr;
}
const clap_preset_discovery_provider* discoveryCreate(const clap_preset_discovery_factory*, const clap_preset_discovery_indexer* indexer, const char* id) {
  if (!indexer || !id || std::strcmp(id, kProviderId) != 0) return nullptr;
  Provider* p = new Provider{{&kProviderDescriptor, nullptr, providerInit, providerDestroy, providerGetMetadata, providerGetExtension}, indexer};
  p->provider.provider_data = p;
  return &p->provider;
}
const clap_preset_discovery_factory kDiscoveryFactory = {discoveryCount, discoveryDescriptor, discoveryCreate};

const clap_host_preset_load* hostPresetLoad(const Plugin* s) {
  return s->host && s->host->get_extension ? static_cast<const clap_host_preset_load*>(s->host->get_extension(s->host, CLAP_EXT_PRESET_LOAD)) : nullptr;
}
bool presetLoadFailed(const Plugin* s, uint32_t kind, const char* location, const char* loadKey, const char* message) {
  const auto* hostLoad = hostPresetLoad(s);
  if (hostLoad && hostLoad->on_error) hostLoad->on_error(s->host, kind, location, loadKey, 0, message);
  return false;
}
bool presetFromLocation(const clap_plugin* p, uint32_t kind, const char* location, const char* loadKey) {
  Plugin* s = self(p);
  if (kind != CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN || location) return presetLoadFailed(s, kind, location, loadKey, "Only the Factory Patches inside the Plugin can be loaded");
  size_t count = 0;
  const FactoryPreset* presets = factoryPresets(&count);
  for (size_t i = 0; loadKey && i < count; ++i) {
    if (std::strcmp(loadKey, presets[i].loadKey) != 0) continue;
    if (!s->instrument->loadPreset(presets[i].state, presets[i].size)) return presetLoadFailed(s, kind, location, loadKey, "The preset is damaged");
    const std::string names[4] = {s->instrument->macroName(0), s->instrument->macroName(1), s->instrument->macroName(2), s->instrument->macroName(3)};
    const char* const raw[4] = {names[0].c_str(), names[1].c_str(), names[2].c_str(), names[3].c_str()};
    setMacroNames(p, raw);
    if (s->hostParams) s->hostParams->rescan(s->host, CLAP_PARAM_RESCAN_VALUES);  // the Macro positions moved with the Patch
    const auto* hostLoad = hostPresetLoad(s);
    if (hostLoad && hostLoad->loaded) hostLoad->loaded(s->host, kind, location, loadKey);
    return true;
  }
  return presetLoadFailed(s, kind, location, loadKey, "No such Factory Patch");
}
const clap_plugin_preset_load kPresetLoad = {presetFromLocation};

// --- plugin ---
bool init(const clap_plugin* p) {
  Plugin* s = self(p);
  if (s->host && s->host->get_extension)
    s->hostParams = static_cast<const clap_host_params*>(s->host->get_extension(s->host, CLAP_EXT_PARAMS));
  uiLog("plugin init: host get_extension id=%s offered=%s", CLAP_EXT_PARAMS, s->hostParams ? "yes" : "no");
  return true;
}

void destroy(const clap_plugin* p) {
  Plugin* s = self(p);
  uiLog("plugin destroy");
  destroyGui(s->gui);
  delete s->bridge;
  delete s->instrument;
  delete s;
}

bool activate(const clap_plugin* p, double sampleRate, uint32_t, uint32_t) {
  Plugin* s = self(p);
  const bool activated = s->instrument->activate(sampleRate);
  uiLog("plugin activate sample_rate=%.0f -> %d", sampleRate, activated ? 1 : 0);
  if (!activated) return false;
  s->sampleRate = sampleRate;
  s->beat = 0.0;
  s->clock = 0;
  std::fill(std::begin(s->gestureOpen), std::end(s->gestureOpen), false);
  std::fill(std::begin(s->uiHolds), std::end(s->uiHolds), false);
  s->active = true;
  return true;
}

void deactivate(const clap_plugin* p) {
  uiLog("plugin deactivate");
  self(p)->active = false;
}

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

void handleEvent(Plugin* s, const clap_event_header* h, const clap_output_events* out, uint32_t frameInBlock) {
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
      const int moved = s->instrument->midi(e->data[0], e->data[1], e->data[2]);
      if (moved >= 0) {
        const uint32_t id = static_cast<uint32_t>(moved);
        if (!s->gestureOpen[id]) s->gestureOpen[id] = pushParam(out, CLAP_EVENT_PARAM_GESTURE_BEGIN, frameInBlock, id, 0.0);
        s->lastMove[id] = s->clock + frameInBlock;
        pushParam(out, CLAP_EVENT_PARAM_VALUE, frameInBlock, id, s->instrument->param(id));
      }
      break;
    }
    case CLAP_EVENT_PARAM_VALUE: {  // the host's own automation or edit: applied, never echoed back
      const auto* e = reinterpret_cast<const clap_event_param_value*>(h);
      s->instrument->setParam(e->param_id, e->value);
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

  s->instrument->applyPendingState();  // a state loaded meanwhile is in before the first event
  applyTransport(s, proc->transport, frames);
  closeStillGestures(s, proc->out_events);
  UiMoves moves{s, proc->out_events};
  s->bridge->drain(uiParamMoved, uiReleased, &moves);  // what the window did since the last block

  const uint32_t eventCount = proc->in_events ? proc->in_events->size(proc->in_events) : 0;
  uint32_t done = 0;
  for (uint32_t i = 0; i < eventCount; ++i) {
    const clap_event_header* h = proc->in_events->get(proc->in_events, i);
    const uint32_t at = std::min(h->time, frames);
    if (at > done) {
      s->instrument->render(left + done, right + done, static_cast<int>(at - done));
      done = at;
    }
    handleEvent(s, h, proc->out_events, at);
  }
  if (frames > done) s->instrument->render(left + done, right + done, static_cast<int>(frames - done));
  s->clock += frames;
  return CLAP_PROCESS_CONTINUE;
}

const void* getExtension(const clap_plugin*, const char* id) {
  const void* found = nullptr;
  if (!id) {
    found = nullptr;
  } else if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) {
    found = &kAudioPorts;
  } else if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) {
    found = &kNotePorts;
  } else if (!std::strcmp(id, CLAP_EXT_PARAMS)) {
    found = &kParams;
  } else if (!std::strcmp(id, CLAP_EXT_STATE)) {
    found = &kState;
  } else if (!std::strcmp(id, CLAP_EXT_GUI)) {
    found = guiExtension();
  } else if (!std::strcmp(id, CLAP_EXT_TIMER_SUPPORT)) {
    found = timerSupportExtension();
  } else if (!std::strcmp(id, CLAP_EXT_PRESET_LOAD) || !std::strcmp(id, CLAP_EXT_PRESET_LOAD_COMPAT)) {
    found = &kPresetLoad;
  }
  uiLogFromAnyThread("get_extension id=%s offered=%s", id ? id : "(null)", found ? "yes" : "no");  // thread-safe in CLAP: any thread, the audio thread too
  return found;
}

void onMainThread(const clap_plugin*) {}

const clap_plugin* createPlugin(const clap_host* host) {
  Plugin* s = new Plugin{};
  s->host = host;
  for (int i = 0; i < 4; ++i) std::snprintf(s->macroNames[i], CLAP_NAME_SIZE, "%s", kParamDefs[i].name);
  s->plugin = {&kDescriptor, s, init, destroy, activate, deactivate, startProcessing, stopProcessing, reset, process, getExtension, onMainThread};
  s->instrument = new Instrument();
  UiBridge::Hooks hooks;
  hooks.requestFlush = [s] {
    if (s->hostParams && s->hostParams->request_flush) s->hostParams->request_flush(s->host);
  };
  hooks.macroNames = [s](const std::string (&names)[4]) {
    const char* const raw[4] = {names[0].c_str(), names[1].c_str(), names[2].c_str(), names[3].c_str()};
    setMacroNames(&s->plugin, raw);
  };
  hooks.markDirty = [s] {
    const auto* hostState = s->host && s->host->get_extension ? static_cast<const clap_host_state*>(s->host->get_extension(s->host, CLAP_EXT_STATE)) : nullptr;
    if (hostState && hostState->mark_dirty) hostState->mark_dirty(s->host);
  };
  s->bridge = new UiBridge(*s->instrument, std::move(hooks));
  s->gui = createGui(&s->plugin, host, s->bridge);
  return &s->plugin;
}

// --- factory ---
uint32_t factoryCount(const clap_plugin_factory*) { return 1; }
const clap_plugin_descriptor* factoryDescriptor(const clap_plugin_factory*, uint32_t index) { return index == 0 ? &kDescriptor : nullptr; }
const clap_plugin* factoryCreate(const clap_plugin_factory*, const clap_host* host, const char* id) {
  if (!host || !id || std::strcmp(id, kPluginId) != 0) {
    uiLog("create_plugin refused: id=%s host=%s", id ? id : "(null)", host ? "given" : "null");
    return nullptr;
  }
  if (!clap_version_is_compatible(host->clap_version)) {
    uiLog("create_plugin refused: host clap version %u.%u.%u is not compatible", host->clap_version.major, host->clap_version.minor, host->clap_version.revision);
    return nullptr;
  }
  uiLog("plugin created id=%s host=\"%s\" version=%s vendor=%s clap=%u.%u.%u", id, host->name ? host->name : "", host->version ? host->version : "",
        host->vendor ? host->vendor : "", host->clap_version.major, host->clap_version.minor, host->clap_version.revision);
  return createPlugin(host);
}
const clap_plugin_factory kFactory = {factoryCount, factoryDescriptor, factoryCreate};

}  // namespace

void setMacroNames(const clap_plugin* plugin, const char* const names[4]) {
  if (!plugin || plugin->desc != &kDescriptor || !names) return;
  Plugin* s = self(plugin);
  if (!s->hostParams) return;  // the host cannot be told, and would keep showing the old names
  bool changed = false;
  for (int i = 0; i < 4; ++i) {
    char next[CLAP_NAME_SIZE];
    if (names[i] && *names[i]) {
      size_t n = std::min(std::strlen(names[i]), static_cast<size_t>(CLAP_NAME_SIZE - 1));
      while (n > 0 && (static_cast<unsigned char>(names[i][n]) & 0xC0) == 0x80) --n;  // never cut a multi-byte character
      std::memcpy(next, names[i], n);
      next[n] = '\0';
    } else {
      std::snprintf(next, sizeof(next), "%s", kParamDefs[i].name);
    }
    if (std::strcmp(next, s->macroNames[i]) != 0) {
      std::memcpy(s->macroNames[i], next, sizeof(next));
      changed = true;
    }
  }
  if (changed) s->hostParams->rescan(s->host, CLAP_PARAM_RESCAN_INFO | CLAP_PARAM_RESCAN_TEXT);
}

GuiController* guiOf(const clap_plugin* plugin) { return plugin && plugin->desc == &kDescriptor ? self(plugin)->gui : nullptr; }

UiBridge* uiBridgeOf(const clap_plugin* plugin) {
  return plugin && plugin->desc == &kDescriptor ? self(plugin)->bridge : nullptr;
}

Instrument* instrumentOf(const clap_plugin* plugin) {
  return plugin && plugin->desc == &kDescriptor ? self(plugin)->instrument : nullptr;
}

}  // namespace otomancer

extern "C" {
bool otomancer_entry_init(const char* path) {
  otomancer::uiLog("entry init path=\"%s\" version=%s", path ? path : "", OTOMANCER_VERSION);
  return true;
}
void otomancer_entry_deinit(void) { otomancer::uiLog("entry deinit"); }
const void* otomancer_entry_get_factory(const char* factoryId) {
  otomancer::uiLog("entry get_factory id=%s", factoryId ? factoryId : "(null)");
  if (!factoryId) return nullptr;
  if (!std::strcmp(factoryId, CLAP_PLUGIN_FACTORY_ID)) return &otomancer::kFactory;
  if (!std::strcmp(factoryId, CLAP_PRESET_DISCOVERY_FACTORY_ID) || !std::strcmp(factoryId, CLAP_PRESET_DISCOVERY_FACTORY_ID_COMPAT)) return &otomancer::kDiscoveryFactory;
  return nullptr;
}
}
