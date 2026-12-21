// The Plugin's instrument, independent of any plugin format: notes, MIDI, the Plugin host's clock and audio blocks of any
// length over one core Engine. One Instrument per Plugin instance: the C ABI of the core is a single global engine and
// cannot serve several instances in one process, so the Plugin uses the Engine class directly.
//
// Real-time rules: the audio thread (render, notes, MIDI, setParam, setEngineParam, applyPendingState) never allocates and never waits for a lock.
// The main thread's setPatch, setMorphEngaged, loadState, saveState and activate may allocate and take the state lock; what
// they change reaches the Engine at the next applyPendingState (render starts with it) or at activate.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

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

  // The state of the project (ADR 0003, 0005): the Instrument owns Patch A and Patch B (slots 0 and 1) as the binary blob the
  // core plays and as the JSON the UI uses, Morph (engaged, position) and the Macro positions. The default Patch is what a
  // new Instrument plays. Main thread; each returns false and changes nothing when it refuses.
  //
  // setPatch: `blob` is a Patch blob of the current schemaVersion or of an older one (shorter; the core fills the defaults for
  // the fields appended since). `json` is kept byte for byte and never read here. `macroNames` (four names, or null) are the
  // names the Plugin shows for the Macros, from the Patch A's JSON that the caller has read.
  bool setPatch(int slot, const void* blob, size_t bytes, std::string_view json, const char* const macroNames[4]);
  bool loadPatchBlob(const void* blob, size_t bytes) { return setPatch(0, blob, bytes, {}, nullptr); }
  // Morph is engaged at the position parameter's value; false while there is no Patch B.
  bool setMorphEngaged(bool engaged);
  bool morphEngaged() const;  // as the project holds it: engaged, with a Patch B
  std::string patchJson(int slot) const;
  std::string macroName(int index) const;  // "" for the generic "Macro n"
  // The state as bytes: a header, the six parameter values, then each slot's blob, JSON and Macro names. Latch is not saved.
  // loadState refuses damaged bytes without changing anything; bytes appended by a later version of the state are ignored.
  std::vector<uint8_t> saveState() const;
  bool loadState(const void* bytes, size_t size);
  // Brings the Engine to what setPatch and loadState last stored. Audio thread (or main while not processing): never blocks;
  // when the main thread is in the middle of a change it waits for the next call.
  void applyPendingState();
  // A Factory Patch preset (docs/plugin-presets.md), which is a saved state: only its Patch A and its Macro positions are taken,
  // as a Patch load does. Patch B, Morph, the Morph position and the output volume stay as they are. Main thread; false and no
  // change for bytes loadState would refuse.
  bool loadPreset(const void* bytes, size_t size);
  // Bumped by every change to Patch A or B that does not come through setParam: a Patch set, a state or a preset loaded. The window
  // polls it (any thread) to know that it must be told.
  uint32_t revision() const { return revision_.load(std::memory_order_acquire); }
  void seed(uint32_t seed);  // fixes the generator behind a Pattern's probability and random order (tests, offline renders)

  // Notes. The sustain pedal holds the note-offs it receives while it is down.
  void noteOn(int note, int velocity);  // velocity 1..127
  void noteOff(int note);
  void allNotesOff();
  void pitchBend(double value);  // -1..+1
  void modWheel(double value);   // 0..1
  void transport(bool play);     // Pattern Play and Stop: only the player's gesture starts a Pattern
  void setLatch(bool on);
  // Capture (docs/plugin-window.md, Morph): freezes the Morph's blend into an ordinary Patch. The Engine is the audio thread's, so the
  // window asks for it there: `captureNow` (audio thread, or the host's parameter flush; never allocates or waits) takes the blend at
  // the Morph position parameter's value, as it stands when the host is not processing too, and `takeCapture` (main thread) hands the
  // answer over once. `ok` is false when Morph was not engaged.
  struct Frozen {
    bool ok = false;
    int side = 0;  // the side whose discrete settings the blend took: 0 A, 1 B
    int dropped[4] = {};
    llmsynth::schema::PatchBlob blob;
  };
  void captureNow();
  bool takeCapture(Frozen& out);
  // An engine parameter by its number in the Patch schema, as the window's editor moves it. Audio thread; ignored for an unknown number.
  void setEngineParam(int id, float value);
  void reset();  // the host's reset: no notes, pedal up, bend and wheel centred
  // A three-byte MIDI message: note on/off, pitch bend, CC 1 (mod wheel), the CCs bound to the Macros 1-4 and to the Morph position
  // (CC 16-20 until the settings say otherwise), CC 64 (sustain), CC 120/123 (all notes off). A bound CC drives its parameter with
  // pickup (docs/input.md): it is ignored until the controller crosses the parameter's value, and again after the parameter moves
  // by any other means; a Morph position CC is ignored while Morph is not engaged. Returns the id of the host parameter a CC
  // moved (ParamId), else -1.
  int midi(uint8_t status, uint8_t data1, uint8_t data2);

  // MIDI learn bindings (docs/plugin-midi.md): the CC of each target, in the order Macro 1-4, Morph position; -1 for none. Entries
  // that are not a learnable CC (1, 64 and 120-127 are fixed, 0..127 only) or that repeat an earlier one are dropped. Any thread.
  static constexpr int kMidiTargets = 5;
  static constexpr int kDefaultMidiBindings[kMidiTargets] = {16, 17, 18, 19, 20};  // Macro 1-4, Morph position
  // The bindings reach the audio thread one entry at a time: for a moment after a change two targets may share a CC.
  void setMidiBindings(const int (&cc)[kMidiTargets]);
  // Learn. `armLearn(target)` (main thread; -1 cancels) makes the next learnable CC, instead of driving anything, a LearnEvent for
  // `target`; a reserved CC meanwhile (CC 1, 64, 120-127) keeps its fixed effect and is reported with `reserved`, and learn stays
  // armed. The window reads it with `takeLearnEvent` (main thread; false when none arrived, only the last of several is kept) and
  // the binding is made by the settings, which `setMidiBindings` then carries here.
  struct LearnEvent {
    int target;
    int cc;
    bool reserved;
  };
  void armLearn(int target);
  bool takeLearnEvent(LearnEvent& out);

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

  // What the engine is doing, for the window: written by render() (audio thread), read from any thread. `peak` is the largest
  // output sample since the previous call, which resets it.
  struct Status {
    int voices;
    float peak;
    bool running, playing;
    int step;  // the step that played last, or -1
  };
  Status status();

  // For tests and tools that read the Engine (the Pattern trace); the Plugin itself never goes through it.
  llmsynth::Engine& engine() { return engine_; }

 private:
  struct PatchState {
    std::vector<uint8_t> blob;  // empty: the default Patch
    std::string json;
    std::string macroNames[4];
  };
  void releasePedal();
  void applyParam(uint32_t id);
  void applyState();  // state_ into the Engine; stateMutex_ held, or no other thread running
  bool activated_ = false;  // the Engine is initialised: before that a parameter is only stored, and activate() applies it

  llmsynth::Engine engine_;
  mutable std::mutex stateMutex_;  // guards state_ and morphEngaged_ between the main thread and the audio thread's apply
  PatchState state_[2];
  bool morphEngaged_ = false;
  bool slotDirty_[2] = {true, true};  // the slot's Patch changed since the Engine took it (both, until the first apply)
  std::atomic<uint32_t> revision_{0};
  Frozen frozen_;                         // written by captureNow between two moves of captureSeq_ (odd while it writes)
  std::atomic<uint32_t> captureSeq_{0};
  uint32_t capturesTaken_ = 0;            // main thread: the sequence number takeCapture last handed over
  std::atomic<int> voices_{0};
  std::atomic<int> pattern_{0};  // running | playing << 1 | (step + 1) << 2
  std::atomic<float> peak_{0.0f};
  std::atomic<bool> pending_{false};  // state_ changed since the Engine took it
  bool snapGain_ = false;             // the next apply sets the output volume without a ramp (a state was loaded)
  bool sustain_ = false;
  bool pedalHeld_[128] = {};  // note-offs held back by the pedal
  std::atomic<double> params_[kParamCount];
  int control(int cc, int value);  // a CC that is not a note message; the id of the parameter it moved, or -1
  std::atomic<int> bindings_[kMidiTargets];
  std::atomic<int> learning_{-1};
  std::atomic<uint32_t> learnEvent_{0};  // 0 none, else 1 << 31 | reserved << 30 | target << 16 | cc
  // Audio thread only. The pickup of each target: the CC it was last fed by, where that controller last was, and the value this
  // pickup last applied (the target moving off it means someone else moved it).
  struct Pickup {
    int cc = -1;
    bool hasController = false, hasApplied = false;
    double controller = 0.0, applied = 0.0;
  } pickup_[kMidiTargets];
  float gain_ = 1.0f;         // the output volume as a linear gain, moving to gainTarget_ at a fixed rate
  float gainTarget_ = 1.0f;
  float gainStep_ = 0.0f;     // per sample
};

}  // namespace otomancer
