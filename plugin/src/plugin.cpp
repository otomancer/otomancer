// The CLAP plugin: an instrument with one stereo output, one note input, six host parameters and no GUI (stage 0).
#include "plugin.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <string>
#include <vector>
#include <cstdio>
#include <cstdlib>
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

constexpr uint32_t kControllerParams = kParamMorphPosition + 1;  // the parameters a MIDI CC can move: Macros and Morph position
constexpr double kGestureTailSeconds = 0.3;  // a controller move stays one gesture until the CC has been still this long

struct Plugin {
  clap_plugin plugin;
  const clap_host* host;
  const clap_host_params* hostParams;  // null when the host cannot be told that a parameter changed
  char macroNames[4][CLAP_NAME_SIZE];
  Instrument* instrument;
  uint64_t clock;                      // frames processed, for the gestures
  bool gestureOpen[kControllerParams];
  uint64_t lastMove[kControllerParams];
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
    if (!s->gestureOpen[id] || s->clock - s->lastMove[id] < tail) continue;
    s->gestureOpen[id] = false;
    pushParam(out, CLAP_EVENT_PARAM_GESTURE_END, 0, id, 0.0);
  }
}

// Parameter changes while the Plugin is not processing; the host calls this on the main thread, with no audio.
void paramsFlush(const clap_plugin* p, const clap_input_events* in, const clap_output_events*) {
  Plugin* s = self(p);
  s->instrument->applyPendingState();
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

// --- plugin ---
bool init(const clap_plugin* p) {
  Plugin* s = self(p);
  if (s->host && s->host->get_extension)
    s->hostParams = static_cast<const clap_host_params*>(s->host->get_extension(s->host, CLAP_EXT_PARAMS));
  return true;
}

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
  s->clock = 0;
  std::fill(std::begin(s->gestureOpen), std::end(s->gestureOpen), false);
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
  if (!std::strcmp(id, CLAP_EXT_AUDIO_PORTS)) return &kAudioPorts;
  if (!std::strcmp(id, CLAP_EXT_NOTE_PORTS)) return &kNotePorts;
  if (!std::strcmp(id, CLAP_EXT_PARAMS)) return &kParams;
  if (!std::strcmp(id, CLAP_EXT_STATE)) return &kState;
  return nullptr;
}

void onMainThread(const clap_plugin*) {}

const clap_plugin* createPlugin(const clap_host* host) {
  Plugin* s = new Plugin{};
  s->host = host;
  for (int i = 0; i < 4; ++i) std::snprintf(s->macroNames[i], CLAP_NAME_SIZE, "%s", kParamDefs[i].name);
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
