#include "bench_runner.h"

#include <cstdarg>
#include <cstdio>
#include <cstring>

#include "otomancer.h"
#include "patch_schema.h"

namespace llmsynth::bench {
namespace {

constexpr uint32_t kFnvOffset = 2166136261u;
constexpr uint32_t kFnvPrime = 16777619u;

uint32_t fnv(uint32_t h, const void* data, size_t n) {
  const auto* p = static_cast<const unsigned char*>(data);
  for (size_t i = 0; i < n; ++i) h = (h ^ p[i]) * kFnvPrime;
  return h;
}
uint32_t fnvU32(uint32_t h, uint32_t v) {
  const unsigned char b[4] = {static_cast<unsigned char>(v), static_cast<unsigned char>(v >> 8), static_cast<unsigned char>(v >> 16),
                              static_cast<unsigned char>(v >> 24)};  // little-endian on every target
  return fnv(h, b, 4);
}

struct Out {
  const Platform& p;
  bool line(const char* fmt, ...) __attribute__((format(printf, 2, 3)));  // false if the line was too long (an ERROR line is emitted instead)
};

bool Out::line(const char* fmt, ...) {
  char buf[kLogBuffer];
  va_list args;
  va_start(args, fmt);
  const int n = std::vsnprintf(buf, sizeof buf, fmt, args);
  va_end(args);
  const bool fits = n >= 0 && n <= kMaxReportLine;
  if (!fits) std::snprintf(buf, sizeof buf, "ERROR report line too long");  // never truncate silently: a cut line would be misread
  p.emit(p.ctx, buf);
  return fits;
}

struct RunStats {
  uint64_t cycles = 0;
  uint32_t frames = 0, blocks = 0, maxBlock = 0, minBlock = 0xFFFFFFFFu;
  int peakVoices = 0;
  uint32_t checksum = kFnvOffset;
};

uint32_t calibrateOverhead(const Platform& p) {
  uint32_t best = 0xFFFFFFFFu;
  for (int i = 0; i < 16; ++i) {
    const uint32_t a = p.cycles(p.ctx);
    const uint32_t b = p.cycles(p.ctx);
    if (b - a < best) best = b - a;
  }
  return best;
}

void account(RunStats& s, uint32_t net, int frames) {
  s.cycles += net;
  s.frames += static_cast<uint32_t>(frames);
  ++s.blocks;
  if (net > s.maxBlock) s.maxBlock = net;
  if (net < s.minBlock) s.minBlock = net;
}

uint32_t floatBits(float f) {
  uint32_t u;
  std::memcpy(&u, &f, sizeof u);
  return u;
}

bool loadPatch(const Job& job, Out& out) {
  if (job.blobSize != llm_patch_size()) {
    out.line("ERROR Patch blob is %d bytes, the core expects %d", job.blobSize, llm_patch_size());
    return false;
  }
  std::memcpy(llm_patch_buffer(0), job.blob, static_cast<size_t>(job.blobSize));
  if (const int rc = llm_load_patch(0); rc != 0) {
    out.line("ERROR the core rejected the Patch (code %d)", rc);
    return false;
  }
  return true;
}

// One run of the core: fresh state (llm_init again is cheap: the tables exist), the first `maxNotes` Note-ons of the script.
RunStats runCore(const Job& job, const Platform& p, uint32_t overhead, int maxNotes, Out& out, bool* ok) {
  RunStats s;
  llm_init(job.sampleRate);
  llm_seed(0);
  if (!loadPatch(job, out)) {
    *ok = false;
    return s;
  }
  llm_all_notes_off();
  float l[kMaxBlock], r[kMaxBlock];
  int next = 0, notes = 0;
  for (uint32_t f = 0; f + static_cast<uint32_t>(job.block) <= job.script.untilFrame; f += static_cast<uint32_t>(job.block)) {
    while (next < job.script.count && job.script.events[next].frame <= f) {
      const NoteEvent& e = job.script.events[next++];
      if (e.kind == NoteKind::On) {
        if (notes < maxNotes) {
          llm_note_on(static_cast<int>(e.note), static_cast<int>(e.velocity));
          ++notes;
        }
      } else {
        llm_note_off(static_cast<int>(e.note));
      }
    }
    const uint32_t c0 = p.cycles(p.ctx);
    llm_process(l, r, job.block);
    const uint32_t c1 = p.cycles(p.ctx);
    for (int i = 0; i < job.block; ++i) {
      s.checksum = fnvU32(s.checksum, floatBits(l[i]));
      s.checksum = fnvU32(s.checksum, floatBits(r[i]));
    }
    if (f >= job.script.measureFrom) {
      const uint32_t d = c1 - c0;
      account(s, d > overhead ? d - overhead : 0u, job.block);
      const int v = llm_active_voices();
      if (v > s.peakVoices) s.peakVoices = v;
    }
  }
  return s;
}

// The effects chain alone, on a deterministic noise stimulus, with the Patch's fx parameters (mirrors Engine::fxParams).
RunStats runFxOnly(const Job& job, const Platform& p, uint32_t overhead, Effects* fx, Out& out, bool* ok) {
  RunStats s;
  if (static_cast<size_t>(job.blobSize) != sizeof(schema::PatchBlob)) {
    out.line("ERROR Patch blob is %d bytes, the core expects %d", job.blobSize, static_cast<int>(sizeof(schema::PatchBlob)));
    *ok = false;
    return s;
  }
  const FxParams f = fxParamsFromBlob(job.blob);

  fx->init(job.sampleRate);
  uint32_t rng = 12345u;
  auto noise = [&rng]() {
    rng ^= rng << 13;
    rng ^= rng >> 17;
    rng ^= rng << 5;
    return 0.25f * static_cast<float>(static_cast<int32_t>(rng)) / 2147483648.0f;
  };
  float l[kMaxBlock], r[kMaxBlock];
  for (uint32_t frame = 0; frame + static_cast<uint32_t>(job.block) <= job.script.untilFrame; frame += static_cast<uint32_t>(job.block)) {
    for (int i = 0; i < job.block; ++i) {
      l[i] = noise();
      r[i] = noise();
    }
    const uint32_t c0 = p.cycles(p.ctx);
    fx->process(f, l, r, job.block);
    const uint32_t c1 = p.cycles(p.ctx);
    for (int i = 0; i < job.block; ++i) {
      s.checksum = fnvU32(s.checksum, floatBits(l[i]));
      s.checksum = fnvU32(s.checksum, floatBits(r[i]));
    }
    if (frame >= job.script.measureFrom) {
      const uint32_t d = c1 - c0;
      account(s, d > overhead ? d - overhead : 0u, job.block);
    }
  }
  return s;
}

bool report(Out& out, const char* name, int notes, const RunStats& s) {
  const uint64_t cps100 = s.frames ? s.cycles * 100u / s.frames : 0u;
  return out.line("RUN name=%s notes=%d blocks=%lu cps100=%lu max_block=%lu min_block=%lu peak=%d sum=0x%08lx", name, notes,
           static_cast<unsigned long>(s.blocks), static_cast<unsigned long>(cps100),
           static_cast<unsigned long>(s.maxBlock), static_cast<unsigned long>(s.blocks ? s.minBlock : 0u), s.peakVoices,
           static_cast<unsigned long>(s.checksum));
}

}  // namespace

FxParams fxParamsFromBlob(const void* blob) {
  schema::PatchBlob patch;
  std::memcpy(&patch, blob, sizeof patch);
  const schema::EngineParams& e = patch.engine;
  FxParams f;
  f.driveAmount = e.fx_drive_amount;
  f.driveMix = e.fx_drive_mix;
  f.chorusRate = e.fx_chorus_rate;
  f.chorusDepth = e.fx_chorus_depth;
  f.chorusMix = e.fx_chorus_mix;
  f.delayTimeMs = delayTimeMs(e.fx_delay_sync != 0, e.fx_delay_time, e.fx_delay_division, patch.tempo);
  f.delayFeedback = e.fx_delay_feedback;
  f.delayDamping = e.fx_delay_damping;
  f.delayPingPong = e.fx_delay_pingPong != 0;
  f.delayMix = e.fx_delay_mix;
  f.reverbSize = e.fx_reverb_size;
  f.reverbDecay = e.fx_reverb_decay;
  f.reverbDamping = e.fx_reverb_damping;
  f.reverbPreDelay = e.fx_reverb_preDelay;
  f.reverbMix = e.fx_reverb_mix;
  f.toneTilt = e.fx_tone_tilt;
  return f;
}

uint32_t inputsHash(const Job& job) {
  uint32_t h = kFnvOffset;
  h = fnv(h, job.blob, static_cast<size_t>(job.blobSize));
  for (int i = 0; i < job.script.count; ++i) {
    const NoteEvent& e = job.script.events[i];
    h = fnvU32(h, e.frame);
    h = fnvU32(h, static_cast<uint32_t>(e.kind));
    h = fnvU32(h, e.note);
    h = fnvU32(h, e.velocity);
  }
  h = fnvU32(h, job.script.measureFrom);
  h = fnvU32(h, job.script.untilFrame);
  h = fnvU32(h, static_cast<uint32_t>(job.sampleRate));
  h = fnvU32(h, static_cast<uint32_t>(job.block));
  return h;
}

int run(const Job& job, const Platform& p, Effects* fxScratch) {
  Out out{p};
  if (job.block < 1 || job.block > kMaxBlock || job.script.untilFrame <= job.script.measureFrom) {
    out.line("ERROR bad block size or measuring window");
    return 2;
  }
  int onCount = 0;
  for (int i = 0; i < job.script.count; ++i) onCount += job.script.events[i].kind == NoteKind::On ? 1 : 0;

  // Boot: the first llm_init of the process generates the wavetables. Timed by the wall clock and by the cycle counter.
  const uint32_t ms0 = p.millis(p.ctx);
  const uint32_t cy0 = p.cycles(p.ctx);
  llm_init(job.sampleRate);
  const uint32_t cy1 = p.cycles(p.ctx);
  const uint32_t ms1 = p.millis(p.ctx);
  const uint32_t overhead = calibrateOverhead(p);

  out.line("LLMBENCH 1 fw=%s patch=%s inputs=0x%08lx", p.firmware, job.patchId, static_cast<unsigned long>(inputsHash(job)));
  out.line("CONFIG sr=%lu block=%d voices=%d reverb_lines=%d cpu_hz=%lu overhead=%lu", static_cast<unsigned long>(job.sampleRate),
           job.block, llm_max_voices(), kReverbLines, static_cast<unsigned long>(p.cpuHz), static_cast<unsigned long>(overhead));
  out.line("SCRIPT notes=%d measure_from=%lu until=%lu", onCount, static_cast<unsigned long>(job.script.measureFrom),
           static_cast<unsigned long>(job.script.untilFrame));
  out.line("WAVETABLE init_ms=%lu init_cycles=%lu", static_cast<unsigned long>(ms1 - ms0), static_cast<unsigned long>(cy1 - cy0));

  struct Entry {
    const char* name;
    int notes;  // -1: the Effects chain alone
  };
  static constexpr Entry kRuns[] = {{"voices-0", 0}, {"voices-1", 1}, {"voices-2", 2}, {"voices-4", 4}, {"voices-8", 8}, {"fx-only", -1}};
  bool ok = true;
  for (const Entry& e : kRuns) {
    if (job.only && std::strcmp(job.only, e.name) != 0) continue;
    const RunStats s = e.notes < 0 ? runFxOnly(job, p, overhead, fxScratch, out, &ok) : runCore(job, p, overhead, e.notes, out, &ok);
    if (!ok) return 1;
    if (!report(out, e.name, e.notes < 0 ? 0 : e.notes, s)) return 3;
  }
  out.line("DONE");
  return 0;
}

}  // namespace llmsynth::bench
