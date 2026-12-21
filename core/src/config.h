// Compile-time configuration of the core. The web build keeps the default of 16 voices; the Daisy Seed3
// build will set LLM_MAX_VOICES=8.
#pragma once

#ifndef LLM_MAX_VOICES
#define LLM_MAX_VOICES 16
#endif

// Lines of the FDN reverb: 8, or 4 for the "lite" option on small targets (e.g. the Daisy Seed3 if it proves too heavy).
#ifndef LLM_REVERB_LINES
#define LLM_REVERB_LINES 8
#endif
static_assert(LLM_REVERB_LINES == 8 || LLM_REVERB_LINES == 4, "LLM_REVERB_LINES must be 8 or 4");

namespace llmsynth {

inline constexpr int kMaxVoices = LLM_MAX_VOICES;
inline constexpr int kReverbLines = LLM_REVERB_LINES;
inline constexpr int kControlInterval = 32;    // samples between control-rate updates
inline constexpr int kMaxBlockFrames = 1024;   // largest block llm_process renders in one call
inline constexpr float kMinSampleRate = 44100.0f;
inline constexpr float kMaxSampleRate = 192000.0f;

}  // namespace llmsynth
