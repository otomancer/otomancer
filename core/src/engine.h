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
  float phase = 0.0f;     // 0..1
  float env = 0.0f;
  float gain = 0.0f;      // smoothed amplitude (oscillator level x voice.level x velocity)
  float frame = 0.0f;     // smoothed wavetable frame position, 0..kTableFrames-1
  // Voice stealing: the old note fades out for a few ms, then the pending note starts.
  bool stealing = false;
  float stealFade = 1.0f;
  bool pending = false;
  int pendingNote = -1;
  float pendingVelocity = 0.0f;
  // Control-rate cache, refreshed every kControlInterval samples.
  float inc = 0.0f;       // phase increment per sample
  int mip = 0;
  float gainStep = 0.0f;
  float frameStep = 0.0f;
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
  uint32_t nextOrder_ = 1;
  int samplesToControl_ = 0;
  schema::PatchBlob patch_;                  // the sounding Patch (slot A)
  alignas(4) unsigned char staging_[2][schema::kPatchBlobSize];
  Voice voices_[kMaxVoices];
};

}  // namespace llmsynth
