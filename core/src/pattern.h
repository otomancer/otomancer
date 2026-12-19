// The Pattern player: arp, sequence and drone on the Note set, plus the key hold layer (held keys and Latch).
// Pure logic over a NoteSink, so it is tested through the C ABI and has no dependency on the voices.
// Fixed storage, no heap; the only randomness is an integer generator, so every target produces the same numbers.
#pragma once
#include <cstdint>

#include "config.h"
#include "patch_schema.h"

namespace llmsynth {

// Where the notes go: the engine's voice allocation (the same path keys take).
class NoteSink {
 public:
  virtual void startNote(int note, int velocity) = 0;  // velocity 1..127
  virtual void stopNote(int note) = 0;

 protected:
  ~NoteSink() = default;
};

// A Pattern-made note event, for tests only (docs/testing.md, Pattern). Gate is 1 at a note-on, 0 at its note-off.
struct TraceEvent {
  uint32_t sample;
  uint8_t note;
  uint8_t velocity;
  uint8_t gate;
};

#ifndef LLM_EVENT_TRACE
#define LLM_EVENT_TRACE 1  // hardware builds set 0
#endif
inline constexpr int kTraceCapacity = 4096;

class PatternPlayer {
 public:
  void init(NoteSink* sink);
  // A Patch load: the Pattern block now in force. Never starts a Pattern; a running one carries on.
  void setPattern(const schema::Pattern& p);

  // Keys (MIDI, on-screen or computer keyboard), through the hold layer.
  void keyOn(int note, int velocity);  // velocity 1..127
  void keyOff(int note);
  void setLatch(bool on);
  bool latch() const { return latch_; }
  // Every sounding note ends (the engine releases the voices); the Pattern and Latch settings stay as they are.
  void allNotesOff();

  // The app's transport. Stop releases the notes, it never cuts them.
  void play();
  void stop();
  bool playing() const { return playing_; }
  // True while the step clock runs (Play, or keys in arp/sequence), or while a drone is held.
  bool running() const { return running_ || droneCount_ > 0; }
  // The step that played last (0-based), or -1 when none has since the start.
  int step() const { return running_ ? lastStep_ : -1; }

  void seed(uint32_t seed);

  // Control-tick processing. `advance` ends notes that are due and starts due steps; it returns true if a step began.
  // `elapse` then moves the clock on by `beats` (the length of the next control interval at the tempo in force).
  bool advance(uint32_t sample);
  void elapse(float beats);
  // Tells the player where the host's beat position is (0..kBeatWrap), to align a start with the division grid.
  void setBeat(float beat, bool aligned) { beat_ = beat; alignStart_ = aligned; }

  void traceEnable(bool on);
  int traceCount() const { return traceCount_; }
  const TraceEvent* trace() const { return trace_; }

  static constexpr int kMaxHeldKeys = 32;
  static constexpr int kMaxSounding = 48;
  static constexpr int kMaxArp = kMaxHeldKeys * 4;
  static constexpr int kMaxArpOut = kMaxArp * 2;
  static constexpr float kBeatWrap = 48.0f;  // a multiple of every division, so wrapping keeps the grid

 private:
  struct Held {
    int note;
    int velocity;
    bool down;    // the key is physically down (not just latched)
    bool direct;  // its voice sounds straight from the key (modes off and drone)
  };
  struct NoteVel {
    int note;
    float velocity;
  };
  struct Sounding {
    int note;
    float beatsLeft;
  };

  bool patternMode() const { return pat_.mode == 1 || pat_.mode == 2; }  // arp or sequence (indices in pattern.cpp)
  int heldIndex(int note) const;
  void removeHeld(int index);
  bool anyDown() const;
  void clearUp();  // forget held keys that are not down
  void startPattern();
  void stopPattern();
  void maybeStopAfterKeys();
  int noteSet(NoteVel* out) const;
  int chordNotes(int* out) const;
  int arpList(const NoteVel* set, int n, NoteVel* out) const;  // `out` holds kMaxArpOut
  void fireStep();
  void emit(int note, float velocity01, float gateBeats);
  void releaseSounding();
  void reconcileDrone();
  void droneOff();
  float rand01();
  void record(int note, int velocity, int gate);

  NoteSink* sink_ = nullptr;
  schema::Pattern pat_ = {};
  Held held_[kMaxHeldKeys];
  int heldCount_ = 0;
  bool latch_ = false;
  bool playing_ = false;
  bool running_ = false;
  int droneNotes_[schema::kChordCapacity];
  int droneCount_ = 0;
  Sounding sounding_[kMaxSounding];
  int soundingCount_ = 0;
  int stepIndex_ = 0;
  int lastStep_ = -1;
  int arpPos_ = 0;
  float grid_ = 0.0f;      // beats until the grid point of the next step
  float untilFire_ = 0.0f; // beats until the next step starts (the grid point plus its swing delay)
  float beat_ = 0.0f;
  bool alignStart_ = false;
  uint32_t seed_ = 1;
  bool seeded_ = false;
  uint32_t startCount_ = 0;
  uint32_t rng_ = 1;
  uint32_t now_ = 0;
  TraceEvent trace_[LLM_EVENT_TRACE ? kTraceCapacity : 1];
  int traceCount_ = 0;
  bool tracing_ = false;
};

}  // namespace llmsynth
