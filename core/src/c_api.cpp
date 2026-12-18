// The C ABI (include/llm_synth.h) over a single static Engine: no heap anywhere.
#include "llm_synth.h"

#include "config.h"
#include "engine.h"
#include "sanitize.h"

namespace {
llmsynth::Engine g_engine;
float g_scratch[2][llmsynth::kMaxBlockFrames];
}  // namespace

extern "C" {

int llm_max_voices(void) { return llmsynth::kMaxVoices; }
void llm_init(float sampleRate) { g_engine.init(sampleRate); }
void* llm_patch_buffer(int slot) { return g_engine.patchBuffer(llmsynth::clampInt(slot, 0, 1)); }
int llm_patch_size(void) { return llmsynth::schema::kPatchBlobSize; }
int llm_load_patch(int slot) { return g_engine.loadPatch(llmsynth::clampInt(slot, 0, 1)); }
void llm_set_param(int id, float value) { g_engine.setParam(id, value); }
int llm_param_count(void) { return llmsynth::schema::kParamCount; }
void llm_set_macro(int index, float value) { g_engine.setMacro(index, value); }
float llm_effective_param(int id) { return g_engine.effectiveParam(id); }
void llm_note_on(int note, int velocity) { g_engine.noteOn(note, velocity); }
void llm_note_off(int note) { g_engine.noteOff(note); }
void llm_all_notes_off(void) { g_engine.allNotesOff(); }
void llm_pitch_bend(float value) { g_engine.pitchBend(value); }
void llm_mod_wheel(float value) { g_engine.modWheel(value); }
void llm_process(float* left, float* right, int frames) {
  if (!left || !right) return;
  g_engine.process(left, right, llmsynth::clampInt(frames, 0, llmsynth::kMaxBlockFrames));
}
int llm_active_voices(void) { return g_engine.activeVoices(); }
float* llm_scratch(int channel) { return g_scratch[llmsynth::clampInt(channel, 0, 1)]; }
int llm_max_block_frames(void) { return llmsynth::kMaxBlockFrames; }

}  // extern "C"
