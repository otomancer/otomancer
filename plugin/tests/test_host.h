// A minimal in-process CLAP host for the tests and the parity tool: it creates the Plugin through its entry points
// (plugin/src/plugin.h), feeds it notes, MIDI and transport and collects the audio it renders. The host side never
// allocates while it processes, so a test can count the Plugin's own allocations.
#pragma once
#include <clap/clap.h>

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <vector>

#include "plugin.h"

namespace testhost {

struct Event {
  uint64_t frame = 0;  // absolute, from the start of the render
  enum Kind { NoteOn, NoteOff, Midi, Param } kind = NoteOn;
  int a = 0, b = 0, c = 0;  // note, velocity 1..127 | note | status, data1, data2 | parameter id
  double value = 0.0;       // Param: the value, in the parameter's own units
};

// What the Plugin sent back to the host while it processed (parameter changes and gestures).
struct OutEvent {
  uint16_t type = 0;
  uint64_t frame = 0;  // absolute, as Event::frame
  uint32_t id = 0;
  double value = 0.0;
};

struct Audio {
  std::vector<float> left, right;
};

class Host {
 public:
  // `paramsRescan`: whether this host offers the params extension (and so can be told a parameter's name changed).
  // `activate`: false leaves the Plugin created and initialised but not activated, as a host that loads the state first does.
  explicit Host(double sampleRate = 48000.0, uint32_t maxFrames = 8192, bool paramsRescan = true, bool activate = true)
      : sampleRate_(sampleRate), maxFrames_(maxFrames), paramsRescan_(paramsRescan) {
    hostParams_ = {rescan, clear, requestFlush};
    host_ = {CLAP_VERSION, this, "test host", "test", "", "0", getHostExtension, nullptr, nullptr, nullptr};
    otomancer_entry_init("");
    factory_ = static_cast<const clap_plugin_factory*>(otomancer_entry_get_factory(CLAP_PLUGIN_FACTORY_ID));
    plugin_ = factory_->create_plugin(factory_, &host_, otomancer::kPluginId);
    ok_ = plugin_ && plugin_->init(plugin_);
    if (activate) ok_ = ok_ && this->activate();
    events_ = {this, size, get};
    out_ = {this, tryPush};
  }
  ~Host() {
    if (plugin_) {
      plugin_->stop_processing(plugin_);
      plugin_->deactivate(plugin_);
      plugin_->destroy(plugin_);
    }
    otomancer_entry_deinit();
  }
  Host(const Host&) = delete;
  Host& operator=(const Host&) = delete;

  bool ok() const { return ok_; }
  bool activate() { return plugin_->activate(plugin_, sampleRate_, 1, maxFrames_) && plugin_->start_processing(plugin_); }
  void deactivate() {
    plugin_->stop_processing(plugin_);
    plugin_->deactivate(plugin_);
  }

  // The state extension: the bytes the Plugin saves, and loading bytes back. `chunk` caps what one stream call moves (a host
  // may hand over a few bytes at a time); the stream is read until it returns 0.
  const clap_plugin_state* stateExt() const {
    return static_cast<const clap_plugin_state*>(plugin_->get_extension(plugin_, CLAP_EXT_STATE));
  }
  bool saveState(std::vector<uint8_t>& bytes, uint32_t chunk = 1u << 20) {
    struct Out { std::vector<uint8_t>* bytes; uint32_t chunk; } o{&bytes, chunk};
    bytes.clear();
    clap_ostream stream = {&o, [](const clap_ostream* s, const void* buffer, uint64_t size) -> int64_t {
                             Out* out = static_cast<Out*>(s->ctx);
                             const uint64_t n = std::min<uint64_t>(size, out->chunk);
                             const uint8_t* b = static_cast<const uint8_t*>(buffer);
                             out->bytes->insert(out->bytes->end(), b, b + n);
                             return static_cast<int64_t>(n);
                           }};
    return stateExt()->save(plugin_, &stream);
  }
  bool loadState(const std::vector<uint8_t>& bytes, uint32_t chunk = 1u << 20) {
    struct In { const std::vector<uint8_t>* bytes; size_t at; uint32_t chunk; } in{&bytes, 0, chunk};
    clap_istream stream = {&in, [](const clap_istream* s, void* buffer, uint64_t size) -> int64_t {
                             In* i = static_cast<In*>(s->ctx);
                             const uint64_t n = std::min<uint64_t>(std::min<uint64_t>(size, i->chunk), i->bytes->size() - i->at);
                             std::memcpy(buffer, i->bytes->data() + i->at, n);
                             i->at += n;
                             return static_cast<int64_t>(n);
                           }};
    return stateExt()->load(plugin_, &stream);
  }
  const clap_plugin* plugin() const { return plugin_; }

  // Timer support, as a host that drives the window's messages: `fireTimer` is one tick of the timer the Plugin registered.
  const clap_plugin_gui* guiExt() const { return static_cast<const clap_plugin_gui*>(plugin_->get_extension(plugin_, CLAP_EXT_GUI)); }
  // Hosts that offer no `clap.timer-support` (Bitwig on Windows): the Plugin asks when its window is created, so this can be set after the Plugin is.
  void offerTimerSupport(bool offered) { timerOffered_ = offered; }
  bool timerRegistered() const { return timerId_ != CLAP_INVALID_ID; }
  uint32_t timerPeriod() const { return timerPeriod_; }
  void fireTimer() {
    const auto* ext = static_cast<const clap_plugin_timer_support*>(plugin_->get_extension(plugin_, CLAP_EXT_TIMER_SUPPORT));
    if (ext && timerId_ != CLAP_INVALID_ID) ext->on_timer(plugin_, timerId_);
  }

  // Preset load (the factory presets): the plugin's extension, and what it told this host.
  const clap_plugin_preset_load* presetLoadExt() const {
    return static_cast<const clap_plugin_preset_load*>(plugin_->get_extension(plugin_, CLAP_EXT_PRESET_LOAD));
  }
  bool loadPreset(const char* loadKey, uint32_t kind = CLAP_PRESET_DISCOVERY_LOCATION_PLUGIN, const char* location = nullptr) {
    return presetLoadExt()->from_location(plugin_, kind, location, loadKey);
  }
  int flushRequests() const { return flushRequests_; }  // request_flush() calls
  int dirtyMarks() const { return dirtyMarks_; }  // state mark_dirty() calls
  int presetsLoaded() const { return presetsLoaded_; }  // loaded() calls
  int presetErrors() const { return presetErrors_; }    // on_error() calls
  // The Patch's Macro names, as the main thread learns them (stage 1 will call this when a Patch loads).
  void setMacroNames(const char* const names[4]) { otomancer::setMacroNames(plugin_, names); }
  otomancer::Instrument* instrument() { return otomancer::instrumentOf(plugin_); }
  otomancer::UiBridge* uiBridge() { return otomancer::uiBridgeOf(plugin_); }

  // The host's transport for the following blocks; without it the blocks carry none.
  void setTransport(double tempo, double beat, bool playing) {
    transport_ = {};
    transport_.header = {sizeof(clap_event_transport), 0, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_TRANSPORT, 0};
    transport_.flags = CLAP_TRANSPORT_HAS_TEMPO | CLAP_TRANSPORT_HAS_BEATS_TIMELINE | (playing ? CLAP_TRANSPORT_IS_PLAYING : 0);
    transport_.tempo = tempo;
    transport_.song_pos_beats = static_cast<clap_beattime>(beat * static_cast<double>(CLAP_BEATTIME_FACTOR));
    hasTransport_ = true;
  }
  void clearTransport() { hasTransport_ = false; }

  // The parameters extension of the Plugin, and what it sent out.
  const clap_plugin_params* params() const {
    return static_cast<const clap_plugin_params*>(plugin_->get_extension(plugin_, CLAP_EXT_PARAMS));
  }
  const std::vector<OutEvent>& sent() const { return sent_; }  // everything sent since the last clearSent()
  void clearSent() { sent_.clear(); }
  uint32_t rescanFlags() const { return rescanFlags_; }
  // Main-thread parameter change while the host is not processing (what a host does with an inactive Plugin).
  void flush(const Event* events, size_t count) {
    queued_ = 0;
    store(events, count, 0, uint64_t(1) << 30);
    clap_output_events out = out_;
    params()->flush(plugin_, &events_, &out);
  }

  // One host block of `frames`: `events` are the ones that fall in [start, start + frames), at their offset in the block.
  // The output goes to left/right, which must hold `frames` floats. Allocation-free.
  clap_process_status block(const Event* events, size_t count, uint64_t start, uint32_t frames, float* left, float* right) {
    curStart_ = start;
    store(events, count, start, frames);
    float* channels[2] = {left, right};
    clap_audio_buffer out = {channels, nullptr, 2, 0, 0};
    clap_process p = {};
    p.steady_time = static_cast<int64_t>(start);
    p.frames_count = frames;
    p.transport = hasTransport_ ? &transport_ : nullptr;
    p.audio_outputs = &out;
    p.audio_outputs_count = 1;
    p.in_events = &events_;
    p.out_events = &out_;
    return plugin_->process(plugin_, &p);
  }

  // Renders `total` frames in host blocks of `blockSize`.
  Audio render(const std::vector<Event>& events, uint64_t total, uint32_t blockSize) {
    Audio a;
    a.left.assign(total, 0.0f);
    a.right.assign(total, 0.0f);
    for (uint64_t at = 0; at < total; at += blockSize) {
      const uint32_t n = static_cast<uint32_t>(std::min<uint64_t>(blockSize, total - at));
      block(events.data(), events.size(), at, n, a.left.data() + at, a.right.data() + at);
    }
    return a;
  }

 private:
  static constexpr size_t kMaxQueued = 256;
  union Stored {
    clap_event_note note;
    clap_event_midi midi;
    clap_event_param_value param;
  };
  void store(const Event* events, size_t count, uint64_t start, uint64_t frames) {
    queued_ = 0;
    for (size_t i = 0; i < count && queued_ < kMaxQueued; ++i) {
      const Event& e = events[i];
      if (e.frame < start || e.frame >= start + frames) continue;
      Stored& s = queue_[queued_++];
      const uint32_t time = static_cast<uint32_t>(e.frame - start);
      if (e.kind == Event::Midi) {
        s.midi = {{sizeof(clap_event_midi), time, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_MIDI, 0}, 0, {static_cast<uint8_t>(e.a), static_cast<uint8_t>(e.b), static_cast<uint8_t>(e.c)}};
      } else if (e.kind == Event::Param) {
        s.param = {};
        s.param.header = {sizeof(clap_event_param_value), time, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_PARAM_VALUE, 0};
        s.param.param_id = static_cast<clap_id>(e.a);
        s.param.note_id = -1;
        s.param.port_index = -1;
        s.param.channel = -1;
        s.param.key = -1;
        s.param.value = e.value;
      } else {
        s.note = {};
        s.note.header = {sizeof(clap_event_note), time, CLAP_CORE_EVENT_SPACE_ID,
                         e.kind == Event::NoteOn ? uint16_t(CLAP_EVENT_NOTE_ON) : uint16_t(CLAP_EVENT_NOTE_OFF), 0};
        s.note.note_id = -1;
        s.note.key = static_cast<int16_t>(e.a);
        s.note.velocity = e.kind == Event::NoteOn ? e.b / 127.0 : 0.0;
      }
    }
  }
  static bool tryPush(const clap_output_events* l, const clap_event_header* h) {
    Host* self = static_cast<Host*>(l->ctx);
    if (self->sent_.size() >= self->sent_.capacity()) return false;  // reserved up front: no allocation while processing
    OutEvent o;
    o.type = h->type;
    o.frame = self->curStart_ + h->time;
    if (h->type == CLAP_EVENT_PARAM_VALUE) {
      const auto* e = reinterpret_cast<const clap_event_param_value*>(h);
      o.id = e->param_id;
      o.value = e->value;
    } else if (h->type == CLAP_EVENT_PARAM_GESTURE_BEGIN || h->type == CLAP_EVENT_PARAM_GESTURE_END) {
      o.id = reinterpret_cast<const clap_event_param_gesture*>(h)->param_id;
    }
    self->sent_.push_back(o);
    return true;
  }
  static void rescan(const clap_host* h, clap_param_rescan_flags flags) { static_cast<Host*>(h->host_data)->rescanFlags_ |= flags; }
  static void clear(const clap_host*, clap_id, clap_param_clear_flags) {}
  static void requestFlush(const clap_host* h) { ++static_cast<Host*>(h->host_data)->flushRequests_; }
  static bool registerTimer(const clap_host* h, uint32_t period, clap_id* id) {
    Host* self = static_cast<Host*>(h->host_data);
    self->timerPeriod_ = period;
    *id = self->timerId_ = 77;
    return true;
  }
  static bool unregisterTimer(const clap_host* h, clap_id) {
    static_cast<Host*>(h->host_data)->timerId_ = CLAP_INVALID_ID;
    return true;
  }
  static void markDirty(const clap_host* h) { ++static_cast<Host*>(h->host_data)->dirtyMarks_; }
  static void presetOnError(const clap_host* h, uint32_t, const char*, const char*, int32_t, const char*) { ++static_cast<Host*>(h->host_data)->presetErrors_; }
  static void presetLoaded(const clap_host* h, uint32_t, const char*, const char*) { ++static_cast<Host*>(h->host_data)->presetsLoaded_; }
  static const void* getHostExtension(const clap_host* h, const char* id) {
    const Host* self = static_cast<const Host*>(h->host_data);
    if (!std::strcmp(id, CLAP_EXT_PRESET_LOAD)) return &self->hostPresetLoad_;
    if (!std::strcmp(id, CLAP_EXT_STATE)) return &self->hostState_;
    if (!std::strcmp(id, CLAP_EXT_TIMER_SUPPORT)) return self->timerOffered_ ? &self->hostTimer_ : nullptr;
    return self->paramsRescan_ && !std::strcmp(id, CLAP_EXT_PARAMS) ? &self->hostParams_ : nullptr;
  }
  static uint32_t size(const clap_input_events* l) { return static_cast<Host*>(l->ctx)->queued_; }
  static const clap_event_header* get(const clap_input_events* l, uint32_t i) {
    Host* h = static_cast<Host*>(l->ctx);
    return i < h->queued_ ? reinterpret_cast<const clap_event_header*>(&h->queue_[i]) : nullptr;
  }

  double sampleRate_;
  uint32_t maxFrames_;
  clap_host host_;
  const clap_plugin_factory* factory_ = nullptr;
  const clap_plugin* plugin_ = nullptr;
  bool ok_ = false;
  clap_input_events events_;
  Stored queue_[kMaxQueued];
  uint32_t queued_ = 0;
  clap_event_transport transport_ = {};
  bool hasTransport_ = false;
  bool paramsRescan_ = true;
  clap_host_params hostParams_;
  clap_host_state hostState_ = {markDirty};
  int dirtyMarks_ = 0;
  clap_host_preset_load hostPresetLoad_ = {presetOnError, presetLoaded};
  clap_host_timer_support hostTimer_ = {registerTimer, unregisterTimer};
  bool timerOffered_ = true;
  clap_id timerId_ = CLAP_INVALID_ID;
  uint32_t timerPeriod_ = 0;
  int presetsLoaded_ = 0, presetErrors_ = 0, flushRequests_ = 0;
  clap_output_events out_;
  std::vector<OutEvent> sent_ = [] { std::vector<OutEvent> v; v.reserve(512); return v; }();
  uint32_t rescanFlags_ = 0;
  uint64_t curStart_ = 0;
};

}  // namespace testhost
