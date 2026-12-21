// The C ABI (include/otomancer.h) over a single static Engine: no heap anywhere.
#include "otomancer.h"

#include <cmath>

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
int llm_load_patch(int slot) { return g_engine.loadPatch(llmsynth::clampInt(slot, 0, 1), llmsynth::schema::kPatchBlobSize); }
int llm_load_patch_sized(int slot, int bytes) { return g_engine.loadPatch(llmsynth::clampInt(slot, 0, 1), bytes); }
void llm_set_param(int id, float value) { g_engine.setParam(id, value); }
int llm_param_count(void) { return llmsynth::schema::kParamCount; }
void llm_set_macro(int index, float value) { g_engine.setMacro(index, value); }
float llm_effective_param(int id) { return g_engine.effectiveParam(id); }
int llm_morph_engage(void) { return g_engine.morphEngage(); }
void llm_morph_leave(void) { g_engine.morphLeave(); }
void llm_morph_position(float value) { g_engine.morphPosition(value); }
void llm_morph_position_now(float value) { g_engine.morphPosition(value, true); }
int llm_morph_engaged(void) { return g_engine.morphEngaged() ? 1 : 0; }
int llm_morph_side(void) { return g_engine.morphSide(); }
void* llm_capture_buffer(void) { return g_engine.captureBuffer(); }
int llm_capture(void) { return g_engine.capture(); }
int llm_capture_dropped(int macro) { return g_engine.captureDropped(macro); }
float llm_current_tempo(void) { return g_engine.tempo(); }
void llm_set_tempo_override(float bpm) { g_engine.setTempoOverride(bpm); }
void llm_set_clock(float tempoBpm, double beatPosition, int running) {
  // the beat is reduced in double first, so a long-running host position keeps its float precision
  g_engine.setClock(tempoBpm, static_cast<float>(std::fmod(beatPosition, static_cast<double>(llmsynth::PatternPlayer::kBeatWrap))), running != 0);
}
void llm_use_internal_clock(void) { g_engine.useInternalClock(); }
void llm_transport(int play) { g_engine.transport(play != 0); }
void llm_set_latch(int on) { g_engine.setLatch(on != 0); }
void llm_seed(unsigned int seed) { g_engine.seed(seed); }
int llm_pattern_running(void) { return g_engine.pattern().running() ? 1 : 0; }
int llm_transport_playing(void) { return g_engine.pattern().playing() ? 1 : 0; }
int llm_pattern_step(void) { return g_engine.pattern().step(); }
void llm_trace_enable(int on) { g_engine.pattern().traceEnable(on != 0); }
int llm_trace_count(void) { return g_engine.pattern().traceCount(); }
static const llmsynth::TraceEvent* traceAt(int i) { return i >= 0 && i < g_engine.pattern().traceCount() ? &g_engine.pattern().trace()[i] : nullptr; }
unsigned int llm_trace_sample(int i) { const auto* e = traceAt(i); return e ? e->sample : 0U; }
int llm_trace_note(int i) { const auto* e = traceAt(i); return e ? e->note : 0; }
int llm_trace_velocity(int i) { const auto* e = traceAt(i); return e ? e->velocity : 0; }
int llm_trace_gate(int i) { const auto* e = traceAt(i); return e ? e->gate : 0; }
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
