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
  enum Kind { NoteOn, NoteOff, Midi } kind = NoteOn;
  int a = 0, b = 0, c = 0;  // note, velocity 1..127 | note | status, data1, data2
};

struct Audio {
  std::vector<float> left, right;
};

class Host {
 public:
  explicit Host(double sampleRate = 48000.0, uint32_t maxFrames = 8192) : sampleRate_(sampleRate) {
    host_ = {CLAP_VERSION, this, "test host", "test", "", "0", nullptr, nullptr, nullptr, nullptr};
    otomancer_entry_init("");
    factory_ = static_cast<const clap_plugin_factory*>(otomancer_entry_get_factory(CLAP_PLUGIN_FACTORY_ID));
    plugin_ = factory_->create_plugin(factory_, &host_, otomancer::kPluginId);
    ok_ = plugin_ && plugin_->init(plugin_) && plugin_->activate(plugin_, sampleRate, 1, maxFrames) && plugin_->start_processing(plugin_);
    events_ = {this, size, get};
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
  const clap_plugin* plugin() const { return plugin_; }
  otomancer::Instrument* instrument() { return otomancer::instrumentOf(plugin_); }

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

  // One host block of `frames`: `events` are the ones that fall in [start, start + frames), at their offset in the block.
  // The output goes to left/right, which must hold `frames` floats. Allocation-free.
  clap_process_status block(const Event* events, size_t count, uint64_t start, uint32_t frames, float* left, float* right) {
    queued_ = 0;
    for (size_t i = 0; i < count && queued_ < kMaxQueued; ++i) {
      const Event& e = events[i];
      if (e.frame < start || e.frame >= start + frames) continue;
      Stored& s = queue_[queued_++];
      const uint32_t time = static_cast<uint32_t>(e.frame - start);
      if (e.kind == Event::Midi) {
        s.midi = {{sizeof(clap_event_midi), time, CLAP_CORE_EVENT_SPACE_ID, CLAP_EVENT_MIDI, 0}, 0, {static_cast<uint8_t>(e.a), static_cast<uint8_t>(e.b), static_cast<uint8_t>(e.c)}};
      } else {
        s.note = {};
        s.note.header = {sizeof(clap_event_note), time, CLAP_CORE_EVENT_SPACE_ID,
                         e.kind == Event::NoteOn ? uint16_t(CLAP_EVENT_NOTE_ON) : uint16_t(CLAP_EVENT_NOTE_OFF), 0};
        s.note.note_id = -1;
        s.note.key = static_cast<int16_t>(e.a);
        s.note.velocity = e.kind == Event::NoteOn ? e.b / 127.0 : 0.0;
      }
    }
    float* channels[2] = {left, right};
    clap_audio_buffer out = {channels, nullptr, 2, 0, 0};
    clap_process p = {};
    p.steady_time = static_cast<int64_t>(start);
    p.frames_count = frames;
    p.transport = hasTransport_ ? &transport_ : nullptr;
    p.audio_outputs = &out;
    p.audio_outputs_count = 1;
    p.in_events = &events_;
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
  };
  static uint32_t size(const clap_input_events* l) { return static_cast<Host*>(l->ctx)->queued_; }
  static const clap_event_header* get(const clap_input_events* l, uint32_t i) {
    Host* h = static_cast<Host*>(l->ctx);
    return i < h->queued_ ? reinterpret_cast<const clap_event_header*>(&h->queue_[i]) : nullptr;
  }

  double sampleRate_;
  clap_host host_;
  const clap_plugin_factory* factory_ = nullptr;
  const clap_plugin* plugin_ = nullptr;
  bool ok_ = false;
  clap_input_events events_;
  Stored queue_[kMaxQueued];
  uint32_t queued_ = 0;
  clap_event_transport transport_ = {};
  bool hasTransport_ = false;
};

}  // namespace testhost
