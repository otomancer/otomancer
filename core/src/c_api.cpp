// The C ABI (include/llm_synth.h) over a single static Engine: no heap anywhere.
#include "llm_synth.h"

#include "config.h"
#include "engine.h"

namespace {
llmsynth::Engine g_engine;
float g_scratch[2][llmsynth::kScratchFrames];
}  // namespace

extern "C" {

int llm_max_voices(void) { return llmsynth::kMaxVoices; }
void llm_init(float sampleRate) { g_engine.init(sampleRate); }
void* llm_patch_buffer(int slot) { return g_engine.patchBuffer(slot); }
int llm_patch_size(void) { return llmsynth::schema::kPatchBlobSize; }
int llm_load_patch(int slot) { return g_engine.loadPatch(slot); }
void llm_set_param(int id, float value) { g_engine.setParam(id, value); }
void llm_note_on(int note, int velocity) { g_engine.noteOn(note, velocity); }
void llm_note_off(int note) { g_engine.noteOff(note); }
void llm_all_notes_off(void) { g_engine.allNotesOff(); }
void llm_process(float* left, float* right, int frames) { g_engine.process(left, right, frames); }
int llm_active_voices(void) { return g_engine.activeVoices(); }
float* llm_scratch(int channel) { return g_scratch[channel <= 0 ? 0 : 1]; }
int llm_scratch_frames(void) { return llmsynth::kScratchFrames; }

}  // extern "C"
