// The core's C ABI: the only surface hosts see (browser worklet, native tests, later a plugin or the Daisy).
// Plain C types, no browser or host dependency. Every value received here is clamped by the core.
#pragma once
#ifdef __cplusplus
extern "C" {
#endif

// Compile-time maximum polyphony of this build (web: 16; Daisy Seed3: 8, later).
int llm_max_voices(void);

// Prepares the core for a sample rate (clamped to 44100..96000), generates the wavetables and loads the
// default Patch. The last call that may allocate: afterwards the core does not touch the heap.
void llm_init(float sampleRate);

// Patch delivery: the host writes the flat binary Patch (generated layout) into the staging buffer of a slot
// (0 = A, 1 = B) and calls llm_load_patch. Returns 0 on success, a negative code if the blob is rejected
// (wrong size or schemaVersion). Every field is clamped, and the accepted, clamped Patch is written back into the
// staging buffer, so the host can read what the core took. Only slot A sounds in this version.
void* llm_patch_buffer(int slot);
int llm_patch_size(void);
int llm_load_patch(int slot);

// A single edit of an Engine parameter by its generated numeric id. Out-of-range ids are ignored,
// values are clamped to the parameter's range (NaN falls back to the default; ints and enums are rounded).
void llm_set_param(int id, float value);

// The effective value of an Engine parameter, in real units (enum index, bool 0 or 1), by the same numeric id.
// "Effective" is pre-modulation: the base value plus the Macro offsets, as clamp01(base + sum(amount/100 * position)) in normalized space mapped back through the curve (smoothed positions; an untargeted parameter reads its base exactly). Hosts read all of
// llm_param_count() of them to report status. Out-of-range ids read as 0.
int llm_param_count(void);
float llm_effective_param(int id);

// Notes: note 0..127, velocity 1..127 (clamped; a note-on with velocity 0 counts as 1).
void llm_note_on(int note, int velocity);
void llm_note_off(int note);
void llm_all_notes_off(void);

// Pitch bend, normalized: -1 (full down) .. +1 (full up); the range in semitones is the Patch's voice.bendRange.
// Values beyond the range are clamped, NaN is ignored. The bend stays where it was set, for sounding and later notes.
void llm_pitch_bend(float value);

// Mod wheel, normalized 0..1 (the `mod-wheel` modulation source); values beyond are clamped, NaN is ignored.
// It stays where it was set, for sounding and later notes.
void llm_mod_wheel(float value);

// A Macro position, normalized 0..1 (index 0..3): the target the core smooths towards at control rate. Out-of-range
// indices and NaN are ignored, values beyond the range are clamped. Loading a Patch sets the positions it stores at once.
// A Macro moves each of its targets by amount/100 * position in the parameter's normalized space (effective value below).
void llm_set_macro(int index, float value);

// Renders `frames` frames of stereo float32 audio into the caller's buffers. `frames` is clamped to
// [0, llm_max_block_frames()]: a larger request renders only the maximum, and the caller must call again for the rest.
// If either pointer is null, nothing happens.
void llm_process(float* left, float* right, int frames);
int llm_max_block_frames(void);

// Read-only state.
int llm_active_voices(void);

// Host-memory helper for WASM hosts: static output buffers (llm_max_block_frames() floats each) inside the core's memory.
float* llm_scratch(int channel);

#ifdef __cplusplus
}
#endif
