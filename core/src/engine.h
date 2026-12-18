// The synthesis engine: voices, Osc A, Amp Env, voice.level. Fixed storage, no heap.
#pragma once
#include <cstdint>

#include "config.h"
#include "patch_schema.h"

namespace llmsynth {

enum class EnvStage : uint8_t { Idle, Attack, Decay, Sustain, Release };

struct Voice {
  EnvStage stage = EnvStage::Idle;
  int note = -1;
  float velocity = 0.0f;  // 0..1
  uint32_t order = 0;     // start order, for stealing
  float env = 0.0f;
  // The two oscillators. Smoothed values move linearly towards their targets over each control interval.
  struct Osc {
    float phase = 0.0f;   // 0..1
    float inc = 0.0f;     // phase increment per sample
    int mip = 0;
    float gain = 0.0f;    // amplitude (oscillator level x voice.level x velocity)
    float gainStep = 0.0f;
    float frame = 0.0f;   // wavetable frame position, 0..kTableFrames-1
    float frameStep = 0.0f;
  };
  Osc a;
  Osc b;
  float fm = 0.0f;        // phase-modulation depth of A by B, in cycles per unit of B (1 = 2 pi rad)
  float fmStep = 0.0f;
  // Noise: a per-voice generator (so a note's noise does not depend on the other voices) tilted by a one-pole filter.
  uint32_t rng = 1;
  float noiseGain = 0.0f;
  float noiseGainStep = 0.0f;
  float noiseLp = 0.0f;     // one-pole low-pass state
  float noiseCoef = 1.0f;   // one-pole coefficient: 1 passes the input unchanged
  float noiseComp = 1.0f;   // keeps the RMS of the tilted noise equal to that of white noise
  bool noiseHighPass = false;  // thin colours: the noise minus its low-passed self
  // Drift: slow per-voice random pitch wander, a low-passed random walk with its own generator.
  uint32_t driftRng = 1;
  float driftStage = 0.0f;  // first low-pass stage
  float drift = 0.0f;       // about -1..+1, scaled by voice.drift cents
  // Voice stealing: the old note fades out for a few ms, then the pending note starts.
  bool stealing = false;
  float stealFade = 1.0f;
  bool pending = false;
  int pendingNote = -1;
  float pendingVelocity = 0.0f;
  // Control-rate cache, refreshed every kControlInterval samples.
  float attackCoeff = 0.0f;
  float decayFactor = 1.0f;
  float releaseFactor = 1.0f;
  float sustain = 1.0f;
};

class Engine {
 public:
  void init(float sampleRate);
  int loadPatch(int slot);       // from the staging buffer of the slot
  void setParam(int id, float value);
  void noteOn(int note, int velocity);
  void noteOff(int note);
  void allNotesOff();
  void process(float* left, float* right, int frames);
  int activeVoices() const;
  void* patchBuffer(int slot);

 private:
  void updateVoice(Voice& v, bool snap);  // control-rate update of one voice from the current Patch
  void startVoice(Voice& v, int note, float velocity);
  Voice& allocateVoice(bool& mustSteal);
  void renderVoice(Voice& v, int count, float* left, float* right);

  float sampleRate_ = 48000.0f;
  float driftCoef_ = 0.0f;   // the Drift low-pass coefficient and the scale that gives it a unit-range swing
  float driftScale_ = 1.0f;
  uint32_t nextOrder_ = 1;
  int samplesToControl_ = 0;
  schema::PatchBlob patch_;                  // the sounding Patch (slot A)
  alignas(4) unsigned char staging_[2][schema::kPatchBlobSize];
  Voice voices_[kMaxVoices];
};

}  // namespace llmsynth
