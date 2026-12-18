// Compile-time configuration of the core. The web build keeps the default of 16 voices; the Daisy Seed3
// build will set LLM_MAX_VOICES=8.
#pragma once

#ifndef LLM_MAX_VOICES
#define LLM_MAX_VOICES 16
#endif

namespace llmsynth {

inline constexpr int kMaxVoices = LLM_MAX_VOICES;
inline constexpr int kControlInterval = 32;    // samples between control-rate updates
inline constexpr int kMaxBlockFrames = 1024;   // largest block llm_process renders in one call
inline constexpr float kMinSampleRate = 44100.0f;
inline constexpr float kMaxSampleRate = 96000.0f;

}  // namespace llmsynth
