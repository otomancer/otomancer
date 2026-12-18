// A minimal WAV writer: 32-bit float, interleaved stereo.
#pragma once
#include <cstdint>
#include <cstring>
#include <string>

#include "render.h"

namespace llmsynth::render {

inline std::string encodeWavFloat32(const Audio& a) {
  const uint32_t frames = static_cast<uint32_t>(a.left.size());
  const uint32_t dataBytes = frames * 2 * 4;
  std::string w;
  auto put32 = [&](uint32_t v) { for (int i = 0; i < 4; ++i) w.push_back(static_cast<char>((v >> (8 * i)) & 0xff)); };
  auto put16 = [&](uint16_t v) { for (int i = 0; i < 2; ++i) w.push_back(static_cast<char>((v >> (8 * i)) & 0xff)); };
  const uint32_t rate = static_cast<uint32_t>(a.sampleRate + 0.5);
  w += "RIFF";
  put32(36 + dataBytes);
  w += "WAVEfmt ";
  put32(16);
  put16(3);  // IEEE float
  put16(2);
  put32(rate);
  put32(rate * 2 * 4);
  put16(2 * 4);
  put16(32);
  w += "data";
  put32(dataBytes);
  for (uint32_t i = 0; i < frames; ++i) {
    for (const float v : {a.left[i], a.right[i]}) {
      uint32_t bits;
      std::memcpy(&bits, &v, 4);
      put32(bits);
    }
  }
  return w;
}

}  // namespace llmsynth::render
