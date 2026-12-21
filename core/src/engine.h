// The synthesis engine: voices and the global effects chain. Fixed storage, no heap.
#pragma once
#include <cstdint>

#include "config.h"
#include "effects.h"
#include "modulation.h"
#include "pattern.h"
#include "patch_schema.h"

namespace llmsynth {

enum class EnvStage : uint8_t { Idle, Attack, Decay, Sustain, Release };

// An ADSR with the response shapes of docs/patch-schema.md (RC attack, 60 dB decay and release), stepped per sample.
struct Envelope {
  EnvStage stage = EnvStage::Idle;
  float value = 0.0f;
  // Control-rate cache, refreshed every kControlInterval samples from the Patch.
  float attackCoeff = 0.0f;
  float decayFactor = 1.0f;
  float releaseFactor = 1.0f;
  float sustain = 1.0f;
};

// A state-variable filter stage (trapezoidal integrators): two states, coefficients derived per sample from g and k.
struct SvfStage {
  float ic1 = 0.0f;
  float ic2 = 0.0f;
};

struct Voice {
  Envelope amp;  // the voice is alive while its Amp Env is not Idle
  int note = -1;
  float velocity = 0.0f;  // 0..1
  uint32_t order = 0;     // start order, for stealing
  Envelope mod;  // the Mod Env
  // Pitch in (fractional) MIDI notes: glides from the previous pitch to the note's.
  float pitch = 60.0f;
  float pitchTarget = 60.0f;
  float pitchStep = 0.0f;  // per control interval
  bool mono = false;       // the voice of the mono/legato modes
  float panPosition = 0.0f;  // -1..+1 before voice.panSpread is applied
  float panL = 1.0f, panR = 1.0f, panLStep = 0.0f, panRStep = 0.0f;
  // The filter: one stage for 12 dB, two cascaded for 24 dB. g, k and the morph weights move linearly per control interval.
  SvfStage svf[2];
  float g = 0.0f, gStep = 0.0f;
  float k = 2.0f, kStep = 0.0f;
  float wLow = 1.0f, wBand = 0.0f, wHigh = 0.0f;
  float wLowStep = 0.0f, wBandStep = 0.0f, wHighStep = 0.0f;
  bool cascade = false;
  // Modulation: LFO1 is per voice; `lfo1Value` is its last output with the fade-in applied. `noteRandom` is fixed for a note.
  Lfo lfo1;
  float lfo1Value = 0.0f;
  float lfoAge = 0.0f;      // seconds since the LFO1 cycle started, for lfo1.fadeIn
  float noteRandom = 0.0f;  // 0..1
  float ampGain = 1.0f, ampGainStep = 0.0f;  // the `amp` destination (tremolo), a gain around 1
  // The two oscillators. Smoothed values move linearly towards their targets over each control interval.
  struct Osc {
    float phase = 0.0f;   // 0..1
    float inc = 0.0f;     // phase increment per sample, moved linearly to its target over each control interval
    float incStep = 0.0f;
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
  float pendingFrom = -1.0f;  // the pitch the pending note glides from (-1: none)
  bool pendingMono = false;
};

class Engine : private NoteSink {
 public:
  void init(float sampleRate);
  int loadPatch(int slot, int bytes);  // from the first `bytes` bytes of the staging buffer of the slot (an older schemaVersion is shorter)
  void setParam(int id, float value);
  void setMacro(int index, float value, bool immediate = false);  // normalized 0..1; smoothed towards at control rate unless immediate
  float effectiveParam(int id) const;  // real units, pre-modulation (base + Macro offsets); 0 for an unknown id
  void noteOn(int note, int velocity);
  void noteOff(int note);
  void allNotesOff();
  // Tempo and clock (docs/patch-schema.md, Tempo): the tempo in force is the external clock's, else the override, else the Patch's.
  void setTempoOverride(float bpm);
  void setClock(float tempoBpm, float beat, bool running);
  void useInternalClock();
  float tempo() const;
  // Morph (docs/patch-schema.md, Morph): A is the Patch in slot A, B the one in slot B.
  int morphEngage();                // 0, or -1 while no Patch B was loaded
  void morphLeave();
  void morphPosition(float p, bool immediate = false);  // 0..1, smoothed at control rate unless immediate; ignored while not engaged
  bool morphEngaged() const { return morph_; }
  int morphSide() const { return side_; }
  void* captureBuffer() { return &capture_; }
  int capture();                    // freezes the blend into captureBuffer(); dropped Macro targets, or -1 if not engaged
  int captureDropped(int macro) const { return macro >= 0 && macro < schema::kMacroCount ? dropped_[macro] : 0; }
  // The Pattern: transport, Latch and the test-only event trace.
  void transport(bool play);
  void setLatch(bool on) { player_.setLatch(on); }
  void seed(uint32_t s) { player_.seed(s); }
  PatternPlayer& pattern() { return player_; }
  const PatternPlayer& pattern() const { return player_; }
  void pitchBend(float value);  // -1..+1
  void modWheel(float value);   // 0..1, the `mod-wheel` source
  void process(float* left, float* right, int frames);
  int activeVoices() const;
  void* patchBuffer(int slot);

 private:
  void startNote(int note, int velocity) override { voiceNoteOn(note, velocity); }
  void stopNote(int note) override { voiceNoteOff(note); }
  void voiceNoteOn(int note, int velocity);
  void voiceNoteOff(int note);
  void patternTick();  // control-rate step of the Pattern clock
  void updateVoice(Voice& v, bool snap);  // control-rate update of one voice from the current Patch
  void startVoice(Voice& v, int note, float velocity, float glideFrom, bool mono);
  void glideTo(Voice& v, float note, float glideFrom);
  Voice* monoVoice();
  void holdPush(int note, float velocity);
  void holdRemove(int note);
  Voice& allocateVoice(bool& mustSteal);
  void renderVoice(Voice& v, int count, float* left, float* right);
  FxParams fxParams() const;
  void snapMacros();
  void refreshEffective();   // eff_ from patch_ (and patchB_ while Morph is engaged) and the smoothed Macro positions
  void applyMacros(const schema::PatchBlob& base, schema::PatchBlob& out) const;
  void stepMotion();         // control-rate step of the Macro positions and the Morph position
  void updateSide();         // the dominant side from the smoothed Morph position, with its hysteresis; moves the Pattern
  const schema::PatchBlob& sideBase() const { return side_ == 0 ? patch_ : patchB_; }
  void stepGlobalModulation();  // control-rate step of LFO2 and of the free-running clock of LFO1
  void newNote(Voice& v, bool restartLfo);  // a note begins on a voice: its Note Random value and, optionally, its LFO1 cycle

  float sampleRate_ = 48000.0f;
  float noiseRateGain_ = 1.0f;  // sqrt(sampleRate_ / 48 kHz): keeps the noise as loud at every rate
  float driftCoef_ = 0.0f;   // the Drift low-pass coefficient and the scale that gives it a unit-range swing
  float driftScale_ = 1.0f;
  uint32_t nextOrder_ = 1;
  uint32_t noteCounter_ = 0;  // notes started so far: the seed of each note's Note Random value
  float bend_ = 0.0f;        // pitch bend, -1..+1
  float wheel_ = 0.0f;       // mod wheel, 0..1
  Lfo lfo2_;                 // global LFO, and its last output
  float lfo2Value_ = 0.0f;
  float lfo1Clock_ = 0.0f;   // free-running LFO1 phase: where a voice with lfo1.retrigger off joins the cycle
  float lastNote_ = -1.0f;   // the last note played, where a glide starts (-1: none yet)
  // Keys held in the mono and legato modes, oldest first: the last one sounds, and is returned to when others are released.
  static constexpr int kMaxHeld = 16;
  int heldNote_[kMaxHeld];
  float heldVelocity_[kMaxHeld];
  int heldCount_ = 0;
  int samplesToControl_ = 0;
  uint32_t sampleCount_ = 0;  // samples rendered since init, the time base of the event trace
  PatternPlayer player_;
  float tempoOverride_ = 0.0f;   // 0: none
  bool externalClock_ = false;
  float externalTempo_ = 120.0f;
  bool externalRunning_ = false;  // the host's transport as last reported; kept for the interface, it never starts or stops a Pattern
  float clockTempo_ = 120.0f;    // the tempo the beat clock runs at: kept for the length of a step, so a change applies from the next one
  float beat_ = 0.0f;            // beat position, wrapped at PatternPlayer::kBeatWrap
  schema::PatchBlob patch_;                  // the sounding Patch (slot A): base values, as the user set them
  schema::PatchBlob eff_;                    // patch_ with the Macro offsets applied: what the voices and effects read
  static constexpr int kMacroSmoothTicks = 30;  // 30 control intervals: about 20 ms at 48 kHz
  float macroPosition_[schema::kMacroCount] = {};  // smoothed positions
  float macroTarget_[schema::kMacroCount] = {};
  int macroTicks_ = 0;                       // control intervals left of the current smoothing
  schema::PatchBlob patchB_;                 // Patch B, the Morph partner (clamped)
  schema::PatchBlob capture_;                // the last Capture
  int dropped_[schema::kMacroCount] = {};
  bool hasB_ = false;
  bool morph_ = false;
  float morphPosition_ = 0.0f;               // smoothed
  float morphTarget_ = 0.0f;
  int morphTicks_ = 0;
  int side_ = 0;                             // 0: A, 1: B
  float morphTempo_ = 120.0f;                // the blended Patch tempo
  alignas(4) unsigned char staging_[2][schema::kPatchBlobSize];
  Voice voices_[kMaxVoices];
  Effects fx_;               // Drive -> Chorus -> Delay -> Reverb -> Tone -> limiter, on the summed voices
};

}  // namespace llmsynth
