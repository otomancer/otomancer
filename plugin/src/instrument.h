// The Plugin's instrument, independent of any plugin format: notes, MIDI, the Plugin host's clock and audio blocks of any
// length over one core Engine. One Instrument per Plugin instance: the C ABI of the core is a single global engine and
// cannot serve several instances in one process, so the Plugin uses the Engine class directly.
//
// Real-time rules: every method except the constructor, activate() and loadPatchBlob() is allocation-free and lock-free.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>

#include "engine.h"

namespace otomancer {

// The host parameters. Their ids are permanent, because saved automation refers to them (docs/plugin-parameters.md): never
// reorder, renumber or reuse them; new parameters get new ids at the end.
enum ParamId : uint32_t {
  kParamMacro1 = 0,  // Macro 1..4 are consecutive: ids 0 to 3
  kParamMacro2 = 1,
  kParamMacro3 = 2,
  kParamMacro4 = 3,
  kParamMorphPosition = 4,
  kParamOutputVolume = 5,
  kParamCount = 6,
};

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
  // A three-byte MIDI message: note on/off, pitch bend, CC 1 (mod wheel), CC 16-19 (Macros 1-4), CC 20 (Morph position),
  // CC 64 (sustain), CC 120/123 (all notes off). Returns the id of the host parameter a CC moved (ParamId), else -1.
  int midi(uint8_t status, uint8_t data1, uint8_t data2);

  // The host parameters (ParamId, in the units of plugin.cpp's table: Macros and Morph position 0..1, output volume in dB,
  // -60 and below is silence). Out-of-range values are clamped, NaN is ignored. Any thread may read; one writes.
  // The Morph position moves nothing while Morph is not engaged, and never engages or leaves it.
  // Main thread while the Plugin host is not processing (params.flush), else the audio thread: CLAP never overlaps the two.
  void setParam(uint32_t id, double value);
  double param(uint32_t id) const;

  // The Plugin host's clock for the block that starts now. Without it the Instrument runs on the Patch's own tempo.
  void setClock(double tempoBpm, double beatPosition, bool running);
  void useInternalClock();

  // Renders any number of frames: a block larger than the core's maximum is rendered in pieces.
  void render(float* left, float* right, int frames);

  // For tests and tools that read the Engine (the Pattern trace); the Plugin itself never goes through it.
  llmsynth::Engine& engine() { return engine_; }

 private:
  void releasePedal();
  void applyParam(uint32_t id);
  bool activated_ = false;  // the Engine is initialised: before that a parameter is only stored, and activate() applies it

  llmsynth::Engine engine_;
  bool sustain_ = false;
  bool pedalHeld_[128] = {};  // note-offs held back by the pedal
  std::atomic<double> params_[kParamCount];
  float gain_ = 1.0f;         // the output volume as a linear gain, moving to gainTarget_ at a fixed rate
  float gainTarget_ = 1.0f;
  float gainStep_ = 0.0f;     // per sample
};

}  // namespace otomancer
