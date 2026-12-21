// The core's C ABI: the only surface hosts see (browser worklet, native tests, later a plugin or the Daisy).
// Plain C types, no browser or host dependency. Every value received here is clamped by the core.
#pragma once
#ifdef __cplusplus
extern "C" {
#endif

// Compile-time maximum polyphony of this build (web: 16; Daisy Seed3: 8, later).
int llm_max_voices(void);

// Prepares the core for a sample rate (clamped to 44100..192000), generates the wavetables and loads the
// default Patch. The last call that may allocate: afterwards the core does not touch the heap.
void llm_init(float sampleRate);

// Patch delivery: the host writes the flat binary Patch (generated layout) into the staging buffer of a slot
// (0 = A, 1 = B) and calls llm_load_patch. Returns 0 on success, a negative code if the blob is rejected
// (wrong size or schemaVersion; llm_load_patch takes exactly llm_patch_size() bytes). Every field is clamped, and the accepted, clamped Patch is written back into the
// staging buffer, so the host can read what the core took. Slot A sounds; slot B only matters to Morph.
void* llm_patch_buffer(int slot);
int llm_patch_size(void);
int llm_load_patch(int slot);

// Like llm_load_patch, for a host that wrote only `bytes` bytes: a blob of an older schemaVersion is shorter, because the
// layout is append-only (docs/adr/0003). The core fills the fields appended since with their defaults. `bytes` must be
// the size of the blob of the schemaVersion the blob announces: a longer blob, a shorter one of the current version, or a
// newer or unknown schemaVersion is rejected (negative code). llm_load_patch(slot) is llm_load_patch_sized(slot, llm_patch_size()).
int llm_load_patch_sized(int slot, int bytes);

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

// Morph (docs/patch-schema.md, Morph). Slot A is Patch A, slot B (llm_load_patch(1)) is Patch B. Engaging blends them live by the
// Morph position 0..1, smoothed at control rate: floats glide in normalized space, ints, enums, bools and the whole Pattern
// switch at 0.5 (with a small hysteresis on the way back), differing modulation routings fade through zero. A Macro position
// moves both sides. Engage fails (-1) while no Patch B was loaded. Engaging starts at position 0. Leaving returns to A as loaded.
int llm_morph_engage(void);
void llm_morph_leave(void);
void llm_morph_position(float value);  // 0..1; NaN is ignored; ignored while Morph is not engaged
// The same without the smoothing: the position is there at once (restoring a saved state, tests that need a known history).
void llm_morph_position_now(float value);
int llm_morph_engaged(void);
// The side that is heard for the discrete settings: 0 = A, 1 = B.
int llm_morph_side(void);
// Capture: freezes the blend at the current (smoothed) position into an ordinary Patch, written to llm_capture_buffer()
// (llm_patch_size() bytes). Returns the number of Macro targets dropped because a slot would have more than 8, or -1
// when Morph is not engaged. llm_capture_dropped(macro) is that count per Macro. Names are not part of the blob.
void* llm_capture_buffer(void);
int llm_capture(void);
int llm_capture_dropped(int macro);

// Tempo and clock. The tempo in force is, in priority order: an external clock's, the tempo override, the Patch's
// `tempo`. Synced LFOs, the synced delay and the Pattern all follow it. An override of 0 (or below 1) clears it.
void llm_set_tempo_override(float bpm);
// The host's clock (plugin host, later MIDI clock): tempo, beat position (quarter notes) and whether its transport
// runs. Calling it switches the core to the external clock; `running` is only recorded, it never starts or stops a Pattern (notes do).
// With an external clock a Pattern starts on the division grid of the beat position.
void llm_set_clock(float tempoBpm, double beatPosition, int running);
// Back to the internal clock (the only one the web build uses).
void llm_use_internal_clock(void);

// Pattern transport (docs/patch-schema.md, Pattern). Play runs the step clock on the stored chord (or a drone);
// it does nothing while pattern.mode is off. Stop releases the notes, never cuts them. Loading a Patch never starts a Pattern.
void llm_transport(int play);
// Latch: a runtime performance control, not stored in the Patch. Released keys stay held until a new key is pressed
// after all keys were released, which starts a fresh set. Turning it off releases the latched notes.
void llm_set_latch(int on);
// Seeds the generator behind `probability` and the `random` order. The seed applies at each start of the Pattern;
// without a call, every start draws a different seed.
void llm_seed(unsigned int seed);
// The tempo the core runs at now, for hosts and tests (the external clock's, else the override, else the Patch's, blended while Morph is engaged).
float llm_current_tempo(void);
// Read-only transport state: the step clock or a drone is running, Play was pressed, the step that played last (-1: none).
int llm_pattern_running(void);
int llm_transport_playing(void);
int llm_pattern_step(void);

// Test-only event trace of the notes the Pattern makes (not exported to WASM): enabling clears it, and it holds up to
// 4096 events. An event is (sample since llm_init, note, velocity, gate), gate 1 at a note-on and 0 at its note-off.
void llm_trace_enable(int on);
int llm_trace_count(void);
unsigned int llm_trace_sample(int index);
int llm_trace_note(int index);
int llm_trace_velocity(int index);
int llm_trace_gate(int index);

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
