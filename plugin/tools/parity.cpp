// Parity render: a Patch played through the Plugin must sound as the core's own render of it (core/tools/render, the
// reference every other host is checked against). Same standard test signal, rendered through the CLAP entry points in host
// blocks of several sizes; the output must agree to within kTolerance (-120 dB; in practice it is bit-exact: same engine code).
// usage: plugin_parity --patch-blob FILE --sample-rate HZ
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "patch_schema.h"
#include "render.h"
#include "test_host.h"

namespace {
constexpr double kTolerance = 1e-6;
}

int main(int argc, char** argv) {
  std::string blobPath;
  double sampleRate = 48000.0;
  for (int i = 1; i + 1 < argc; i += 2) {
    if (!std::strcmp(argv[i], "--patch-blob")) blobPath = argv[i + 1];
    else if (!std::strcmp(argv[i], "--sample-rate")) sampleRate = std::atof(argv[i + 1]);
  }
  std::ifstream f(blobPath, std::ios::binary);
  const std::string blob((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
  if (blobPath.empty() || blob.size() != sizeof(llmsynth::schema::PatchBlob)) {
    std::fputs("usage: plugin_parity --patch-blob FILE --sample-rate HZ\n", stderr);
    return 2;
  }
  llmsynth::schema::PatchBlob patch;
  std::memcpy(&patch, blob.data(), sizeof(patch));

  // The reference: the core's render of the standard signal. A Pattern Patch plays from the held chord, as in the Plugin
  // (a Plugin host cannot press Play).
  using namespace llmsynth::render;
  const Script script = standardSignal(false, patch.tempo, sampleRate);
  Audio reference;
  std::string err;
  if (!renderPatch(blob.data(), blob.size(), script, sampleRate, 0, &reference, &err)) {
    std::fprintf(stderr, "reference render failed: %s\n", err.c_str());
    return 2;
  }
  std::vector<testhost::Event> events;
  for (const Event& e : script.events)
    events.push_back({e.frame, e.kind == Event::On ? testhost::Event::NoteOn : testhost::Event::NoteOff, e.note, e.velocity, 0});

  int status = 0;
  for (const uint32_t block : {128u, 37u, 1024u, 4096u}) {
    testhost::Host host(sampleRate);
    if (!host.ok() || !host.instrument()->loadPatchBlob(blob.data(), blob.size())) {
      std::fputs("the Plugin did not start or rejected the Patch\n", stderr);
      return 2;
    }
    host.instrument()->seed(0);
    const testhost::Audio out = host.render(events, reference.left.size(), block);
    double worst = 0.0;
    for (size_t i = 0; i < out.left.size(); ++i)
      worst = std::fmax(worst, std::fmax(std::fabs(out.left[i] - reference.left[i]), std::fabs(out.right[i] - reference.right[i])));
    const bool ok = worst <= kTolerance;
    std::printf("%s block %u: max difference %g over %zu frames\n", ok ? "ok  " : "FAIL", block, worst, out.left.size());
    if (!ok) status = 1;
  }
  return status;
}
