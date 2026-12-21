// llm_render: renders a Patch offline through the core, writes a WAV and reports loudness and render checks.
// See usage() below, docs/testing.md (Render tool) and scripts/render.ts, which accepts a Patch as JSON.
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "event_script.h"
#include "patch_schema.h"
#include "render.h"
#include "wav.h"

using namespace llmsynth::render;

namespace {

void usage() {
  std::fputs(
      "usage: llm_render --patch-blob FILE [options]\n"
      "  --patch-blob FILE     the Patch as the core's flat binary blob (scripts/render.ts converts a Patch from JSON)\n"
      "  --script FILE         an event script (see event_script.h); default: the standard loudness test signal\n"
      "  --sample-rate HZ      44100..192000, default 48000\n"
      "  --seed N              seed of the run, default 0\n"
      "  --out FILE.wav        write the render as 32-bit float stereo WAV\n"
      "  --write-script FILE   write the resolved event script (exact frames, the signal's length) for other hosts\n"
      "  --check               exit 1 if a render check fails: non-finite samples, silence, clipping\n"
      "  --expect-lufs X       with --check, also require the loudness to be X +- --tolerance (default 1) LUFS\n"
      "  --tolerance LU\n"
      "the report is JSON on stdout.\n",
      stderr);
}

bool readFile(const std::string& path, std::string* out) {
  std::ifstream f(path, std::ios::binary);
  if (!f) return false;
  out->assign(std::istreambuf_iterator<char>(f), std::istreambuf_iterator<char>());
  return true;
}

bool writeFile(const std::string& path, const std::string& data) {
  std::ofstream f(path, std::ios::binary);
  f.write(data.data(), static_cast<std::streamsize>(data.size()));
  return static_cast<bool>(f);
}

std::string num(double v) {  // JSON has no infinity: an unmeasurable value is null
  if (!std::isfinite(v)) return "null";
  char buf[64];
  std::snprintf(buf, sizeof(buf), "%.3f", v);
  return buf;
}

std::string jsonString(const std::string& s) {
  std::string out = "\"";
  for (const char c : s) {
    if (c == '"' || c == '\\') out += '\\';
    out += c;
  }
  return out + "\"";
}

// The standard loudness test signal for a Patch blob: it follows the Patch's own tempo and runs the Pattern signal
// only if the Patch has a Pattern. A blob of the wrong size gets the default tempo and no Pattern; renderPatch
// reports the size mismatch.
Script standardSignalFor(const std::string& blob, double sampleRate) {
  llmsynth::schema::PatchBlob patch;
  float tempo = 120.0f;
  bool hasPattern = false;
  if (blob.size() == sizeof(patch)) {
    std::memcpy(&patch, blob.data(), sizeof(patch));
    hasPattern = patch.pattern.mode != 0;
    if (std::isfinite(patch.tempo)) tempo = std::fmin(std::fmax(patch.tempo, 40.0f), 240.0f);
  }
  return standardSignal(hasPattern, tempo, sampleRate);
}

}  // namespace

int main(int argc, char** argv) {
  std::string blobPath, scriptPath, outPath, scriptOut;
  double sampleRate = 48000.0;
  uint32_t seed = 0;
  bool check = false;
  Expectation expect;
  for (int i = 1; i < argc; ++i) {
    const std::string arg = argv[i];
    auto value = [&]() -> const char* { return i + 1 < argc ? argv[++i] : nullptr; };
    const char* v = nullptr;
    if (arg == "--check") check = true;
    else if (arg == "--patch-blob" && (v = value())) blobPath = v;
    else if (arg == "--script" && (v = value())) scriptPath = v;
    else if (arg == "--out" && (v = value())) outPath = v;
    else if (arg == "--write-script" && (v = value())) scriptOut = v;
    else if (arg == "--sample-rate" && (v = value())) sampleRate = std::atof(v);
    else if (arg == "--seed" && (v = value())) seed = static_cast<uint32_t>(std::strtoul(v, nullptr, 10));
    else if (arg == "--expect-lufs" && (v = value())) { expect.checkLoudness = true; expect.targetLufs = std::atof(v); }
    else if (arg == "--tolerance" && (v = value())) expect.toleranceLu = std::atof(v);
    else { usage(); return 2; }
  }
  if (blobPath.empty() || !(sampleRate >= 44100.0 && sampleRate <= 192000.0)) {
    usage();
    return 2;
  }

  std::string blob;
  if (!readFile(blobPath, &blob)) {
    std::fprintf(stderr, "cannot read %s\n", blobPath.c_str());
    return 2;
  }

  Script script;
  std::string err;
  if (scriptPath.empty()) {
    script = standardSignalFor(blob, sampleRate);
  } else {
    std::string text;
    if (!readFile(scriptPath, &text)) {
      std::fprintf(stderr, "cannot read %s\n", scriptPath.c_str());
      return 2;
    }
    if (!parseEventScript(text, sampleRate, &script, &err)) {
      std::fprintf(stderr, "%s: %s\n", scriptPath.c_str(), err.c_str());
      return 2;
    }
  }

  Audio audio;
  if (!renderPatch(blob.data(), blob.size(), script, sampleRate, seed, &audio, &err)) {
    std::fprintf(stderr, "render failed: %s\n", err.c_str());
    return 2;
  }
  if (!outPath.empty() && !writeFile(outPath, encodeWavFloat32(audio))) {
    std::fprintf(stderr, "cannot write %s\n", outPath.c_str());
    return 2;
  }
  if (!scriptOut.empty()) {
    // The signal as rendered, with the tail: replay it elsewhere and the output has exactly this length.
    Script resolved = script;
    resolved.untilFrame = audio.left.size();
    if (!writeFile(scriptOut, formatEventScript(resolved))) {
      std::fprintf(stderr, "cannot write %s\n", scriptOut.c_str());
      return 2;
    }
  }

  const Report r = analyze(audio);
  const std::vector<std::string> failures = check ? checkReport(r, expect) : std::vector<std::string>{};
  std::printf("{\"lufs\":%s,\"truePeakDbtp\":%s,\"nonSilent\":%s,\"nonFinite\":%llu,\"seconds\":%s,\"frames\":%llu,"
              "\"sampleRate\":%s,\"seed\":%u",
              num(r.lufs).c_str(), num(r.truePeakDbtp).c_str(), r.nonSilent ? "true" : "false",
              static_cast<unsigned long long>(r.nonFinite), num(r.seconds).c_str(), static_cast<unsigned long long>(r.frames),
              num(sampleRate).c_str(), seed);
  if (check) {
    std::printf(",\"passed\":%s,\"failures\":[", failures.empty() ? "true" : "false");
    for (size_t i = 0; i < failures.size(); ++i) std::printf("%s%s", i ? "," : "", jsonString(failures[i]).c_str());
    std::printf("]");
  }
  std::printf("}\n");
  return failures.empty() ? 0 : 1;
}
