// The Plugin's instrument, independent of any plugin format: notes, MIDI, the Plugin host's clock and audio blocks of any
// length over one core Engine. One Instrument per Plugin instance: the C ABI of the core is a single global engine and
// cannot serve several instances in one process, so the Plugin uses the Engine class directly.
//
// Real-time rules: every method except the constructor, activate() and loadPatchBlob() is allocation-free and lock-free.
#pragma once
#include <cstddef>
#include <cstdint>

#include "engine.h"

namespace otomancer {

class Instrument {
 public:
  // An Engine is large (the delay lines are sized for 192 kHz): create an Instrument with `new`, never on the stack.
  Instrument();

  // Main thread. The core supports 44.1..192 kHz; a host at another rate (CLAP hosts may be tested from 1 kHz to 768 kHz) gets
  // the nearest supported rate: free of crashes and of non-finite samples, but at the wrong pitch. False only for a rate that is not a positive number.
  bool activate(double sampleRate);

  // The default Patch is what a new Instrument plays. A Patch blob of the current layout, as the core's schema generates it.
  bool loadPatchBlob(const void* blob, size_t bytes);
  void seed(uint32_t seed);  // fixes the generator behind a Pattern's probability and random order (tests, offline renders)

  // Notes. The sustain pedal holds the note-offs it receives while it is down.
  void noteOn(int note, int velocity);  // velocity 1..127
  void noteOff(int note);
  void allNotesOff();
  void reset();  // the host's reset: no notes, pedal up, bend and wheel centred
  // A three-byte MIDI message: note on/off, pitch bend, CC 1 (mod wheel), CC 64 (sustain), CC 120/123 (all notes off).
  void midi(uint8_t status, uint8_t data1, uint8_t data2);

  // The Plugin host's clock for the block that starts now. Without it the Instrument runs on the Patch's own tempo.
  void setClock(double tempoBpm, double beatPosition, bool running);
  void useInternalClock();

  // Renders any number of frames: a block larger than the core's maximum is rendered in pieces.
  void render(float* left, float* right, int frames);

  // For tests and tools that read the Engine (the Pattern trace); the Plugin itself never goes through it.
  llmsynth::Engine& engine() { return engine_; }

 private:
  void releasePedal();

  llmsynth::Engine engine_;
  bool sustain_ = false;
  bool pedalHeld_[128] = {};  // note-offs held back by the pedal
};

}  // namespace otomancer
