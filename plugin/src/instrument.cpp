#include "instrument.h"

#include "blob_load.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <iterator>
#include <mutex>

namespace otomancer {

namespace {
// Engine::init fills the core's global wavetables the first time: initialisations of two instances must not overlap.
std::mutex g_initMutex;
}  // namespace

namespace {
constexpr int kMorphTarget = 4;
constexpr double kPickupEpsilon = 1e-6;
bool reservedCc(int cc) { return cc == 1 || cc == 64 || (cc >= 120 && cc <= 127); }
constexpr double kVolumeMinDb = -60.0, kVolumeMaxDb = 6.0;
constexpr double kGainRampSeconds = 0.01;  // a full-scale gain change takes this long, so a change never steps
}  // namespace

Instrument::Instrument() {
  for (auto& p : params_) p.store(0.0, std::memory_order_relaxed);
  for (int i = 0; i < kMidiTargets; ++i) bindings_[i].store(Instrument::kDefaultMidiBindings[i], std::memory_order_relaxed);
  static_assert(std::atomic<double>::is_always_lock_free, "parameters are read from the main thread while the audio thread writes them");
}

namespace {
double clampParam(uint32_t id, double value) {
  return id == kParamOutputVolume ? std::clamp(value, kVolumeMinDb, kVolumeMaxDb) : std::clamp(value, 0.0, 1.0);
}
}  // namespace

void Instrument::setParam(uint32_t id, double value) {
  if (id >= kParamCount || !std::isfinite(value)) return;
  params_[id].store(clampParam(id, value), std::memory_order_relaxed);
  applyParam(id);
}

double Instrument::param(uint32_t id) const { return id < kParamCount ? params_[id].load(std::memory_order_relaxed) : 0.0; }

void Instrument::applyParam(uint32_t id) {
  if (!activated_) return;
  const double v = param(id);
  if (id <= kParamMacro4) engine_.setMacro(static_cast<int>(id), static_cast<float>(v));
  else if (id == kParamMorphPosition) engine_.morphPosition(static_cast<float>(v));  // ignored by the core unless engaged
  else if (id == kParamOutputVolume) gainTarget_ = v <= kVolumeMinDb ? 0.0f : static_cast<float>(std::pow(10.0, v / 20.0));
}

bool Instrument::activate(double sampleRate) {
  if (!(sampleRate > 0.0 && std::isfinite(sampleRate))) return false;
  {
    const std::lock_guard<std::mutex> lock(g_initMutex);
    engine_.init(static_cast<float>(sampleRate));
  }
  activated_ = true;
  gainStep_ = static_cast<float>(1.0 / (kGainRampSeconds * sampleRate));
  for (uint32_t id = 0; id < kParamCount; ++id) applyParam(id);
  gain_ = gainTarget_;  // a fresh start has no ramp
  reset();
  {
    const std::lock_guard<std::mutex> lock(stateMutex_);  // the Engine was rebuilt: the project goes back in
    slotDirty_[0] = slotDirty_[1] = true;
    applyState();
  }
  return true;
}

namespace {
constexpr char kStateMagic[4] = {'O', 'T', 'M', 'S'};
constexpr uint32_t kStateVersion = 1;
constexpr size_t kMaxJsonBytes = 8u << 20, kMaxNameBytes = 4096;

bool validBlob(const void* blob, size_t bytes) {
  llmsynth::schema::PatchBlob scratch;
  return bytes <= sizeof(llmsynth::schema::PatchBlob) &&
         llmsynth::expandBlob(blob, static_cast<int>(bytes), llmsynth::schema::kBlobSizes, llmsynth::schema::kSchemaVersion, scratch);
}
void put32(std::vector<uint8_t>& out, uint32_t v) {
  for (int i = 0; i < 4; ++i) out.push_back(static_cast<uint8_t>(v >> (8 * i)));
}
void putBytes(std::vector<uint8_t>& out, const void* p, size_t n) {
  put32(out, static_cast<uint32_t>(n));
  const uint8_t* b = static_cast<const uint8_t*>(p);
  out.insert(out.end(), b, b + n);
}
struct Reader {
  const uint8_t* p;
  size_t left;
  bool take(void* dst, size_t n) {
    if (n > left) return false;
    if (n) std::memcpy(dst, p, n);
    p += n;
    left -= n;
    return true;
  }
  bool u32(uint32_t& v) {
    uint8_t b[4];
    if (!take(b, 4)) return false;
    v = static_cast<uint32_t>(b[0]) | static_cast<uint32_t>(b[1]) << 8 | static_cast<uint32_t>(b[2]) << 16 | static_cast<uint32_t>(b[3]) << 24;
    return true;
  }
  bool bytes(std::vector<uint8_t>& out, size_t cap) {
    uint32_t n;
    if (!u32(n) || n > cap || n > left) return false;
    out.assign(p, p + n);
    p += n;
    left -= n;
    return true;
  }
  bool string(std::string& out, size_t cap) {
    uint32_t n;
    if (!u32(n) || n > cap || n > left) return false;
    out.assign(reinterpret_cast<const char*>(p), n);
    p += n;
    left -= n;
    return true;
  }
};
}  // namespace

bool Instrument::setPatch(int slot, const void* blob, size_t bytes, std::string_view json, const char* const macroNames[4]) {
  if (slot < 0 || slot > 1 || !blob || !validBlob(blob, bytes) || json.size() > kMaxJsonBytes) return false;
  PatchState next;
  next.blob.assign(static_cast<const uint8_t*>(blob), static_cast<const uint8_t*>(blob) + bytes);
  next.json.assign(json);
  for (int i = 0; i < 4; ++i)
    if (macroNames && macroNames[i]) next.macroNames[i].assign(macroNames[i], strnlen(macroNames[i], kMaxNameBytes));
  {
    const std::lock_guard<std::mutex> lock(stateMutex_);
    state_[slot] = std::move(next);
    slotDirty_[slot] = true;
    revision_.fetch_add(1, std::memory_order_release);
    pending_.store(true, std::memory_order_release);
  }
  return true;
}

bool Instrument::setMorphEngaged(bool engaged) {
  const std::lock_guard<std::mutex> lock(stateMutex_);
  if (engaged && state_[1].blob.empty()) return false;
  morphEngaged_ = engaged;
  pending_.store(true, std::memory_order_release);
  return true;
}

bool Instrument::morphEngaged() const {
  const std::lock_guard<std::mutex> lock(stateMutex_);
  return morphEngaged_;
}

void Instrument::captureNow() {
  const uint32_t seq = captureSeq_.load(std::memory_order_relaxed);
  captureSeq_.store(seq + 1, std::memory_order_relaxed);  // odd: being written
  std::atomic_thread_fence(std::memory_order_release);
  frozen_.ok = false;
  if (activated_ && engine_.morphEngaged()) {
    // Without audio running the glide to the position has not moved: the blend is taken where the parameter says.
    engine_.morphPosition(static_cast<float>(param(kParamMorphPosition)), true);
    if (engine_.capture() >= 0) {
      frozen_.ok = true;
      frozen_.side = engine_.morphSide();
      std::memcpy(&frozen_.blob, engine_.captureBuffer(), sizeof(frozen_.blob));
      for (int i = 0; i < 4; ++i) frozen_.dropped[i] = engine_.captureDropped(i);
    }
  }
  captureSeq_.store(seq + 2, std::memory_order_release);
}

bool Instrument::takeCapture(Frozen& out) {
  const uint32_t seq = captureSeq_.load(std::memory_order_acquire);
  if (seq == capturesTaken_ || (seq & 1u)) return false;
  out = frozen_;
  std::atomic_thread_fence(std::memory_order_acquire);
  if (captureSeq_.load(std::memory_order_relaxed) != seq) return false;  // written again meanwhile: the next poll takes it
  capturesTaken_ = seq;
  return true;
}

std::string Instrument::patchJson(int slot) const {
  const std::lock_guard<std::mutex> lock(stateMutex_);
  return slot == 0 || slot == 1 ? state_[slot].json : std::string();
}

std::string Instrument::macroName(int index) const {
  const std::lock_guard<std::mutex> lock(stateMutex_);
  return index >= 0 && index < 4 ? state_[0].macroNames[index] : std::string();
}

// Layout (little-endian): "OTMS", u32 version, u32 flags (bit 0: Morph engaged), six float64 parameter values, then for each of
// Patch A and B: u32 blob length and blob (0: the default Patch), u32 JSON length and JSON, four u32-length Macro names.
std::vector<uint8_t> Instrument::saveState() const {
  std::vector<uint8_t> out(kStateMagic, kStateMagic + 4);
  const std::lock_guard<std::mutex> lock(stateMutex_);
  put32(out, kStateVersion);
  put32(out, morphEngaged_ ? 1u : 0u);
  for (uint32_t id = 0; id < kParamCount; ++id) {
    const double v = param(id);
    uint64_t bits;
    std::memcpy(&bits, &v, 8);
    for (int i = 0; i < 8; ++i) out.push_back(static_cast<uint8_t>(bits >> (8 * i)));
  }
  for (const PatchState& p : state_) {
    putBytes(out, p.blob.data(), p.blob.size());
    putBytes(out, p.json.data(), p.json.size());
    for (const std::string& n : p.macroNames) putBytes(out, n.data(), n.size());
  }
  return out;
}

namespace {
struct ParsedState {
  uint32_t flags = 0;
  double values[kParamCount];
  std::vector<uint8_t> blob[2];
  std::string json[2];
  std::string macroNames[2][4];
};
bool parseState(const void* bytes, size_t size, ParsedState& out) {
  if (!bytes && size) return false;
  Reader in{static_cast<const uint8_t*>(bytes), size};
  char magic[4];
  uint32_t version;
  if (!in.take(magic, 4) || std::memcmp(magic, kStateMagic, 4) != 0 || !in.u32(version) || version < 1 || !in.u32(out.flags)) return false;
  for (double& v : out.values) {
    uint8_t b[8];
    uint64_t bits = 0;
    if (!in.take(b, 8)) return false;
    for (int i = 0; i < 8; ++i) bits |= static_cast<uint64_t>(b[i]) << (8 * i);
    std::memcpy(&v, &bits, 8);
    if (!std::isfinite(v)) return false;
  }
  for (int slot = 0; slot < 2; ++slot) {
    std::vector<uint8_t>& blob = out.blob[slot];
    if (!in.bytes(blob, sizeof(llmsynth::schema::PatchBlob)) || (!blob.empty() && !validBlob(blob.data(), blob.size()))) return false;
    if (!in.string(out.json[slot], kMaxJsonBytes)) return false;
    for (std::string& n : out.macroNames[slot])
      if (!in.string(n, kMaxNameBytes)) return false;
  }
  return true;
}
}  // namespace

bool Instrument::loadState(const void* bytes, size_t size) {
  ParsedState s;
  if (!parseState(bytes, size, s)) return false;
  const std::lock_guard<std::mutex> lock(stateMutex_);
  for (uint32_t id = 0; id < kParamCount; ++id) params_[id].store(clampParam(id, s.values[id]), std::memory_order_relaxed);
  for (int slot = 0; slot < 2; ++slot) {
    state_[slot].blob = std::move(s.blob[slot]);
    state_[slot].json = std::move(s.json[slot]);
    for (int i = 0; i < 4; ++i) state_[slot].macroNames[i] = std::move(s.macroNames[slot][i]);
  }
  slotDirty_[0] = slotDirty_[1] = true;
  morphEngaged_ = (s.flags & 1u) != 0 && !state_[1].blob.empty();
  snapGain_ = true;
  revision_.fetch_add(1, std::memory_order_release);
  pending_.store(true, std::memory_order_release);
  return true;
}

bool Instrument::loadPreset(const void* bytes, size_t size) {
  ParsedState s;
  if (!parseState(bytes, size, s) || s.blob[0].empty()) return false;
  const std::lock_guard<std::mutex> lock(stateMutex_);
  for (uint32_t id = kParamMacro1; id <= kParamMacro4; ++id) params_[id].store(clampParam(id, s.values[id]), std::memory_order_relaxed);
  state_[0].blob = std::move(s.blob[0]);
  state_[0].json = std::move(s.json[0]);
  for (int i = 0; i < 4; ++i) state_[0].macroNames[i] = std::move(s.macroNames[0][i]);
  slotDirty_[0] = true;
  revision_.fetch_add(1, std::memory_order_release);
  pending_.store(true, std::memory_order_release);
  return true;
}

void Instrument::applyPendingState() {
  if (!pending_.load(std::memory_order_acquire)) return;
  std::unique_lock<std::mutex> lock(stateMutex_, std::try_to_lock);
  if (lock.owns_lock()) applyState();
}

void Instrument::applyState() {
  if (!activated_) return;  // activate() brings it in
  pending_.store(false, std::memory_order_relaxed);
  engine_.morphLeave();
  for (int slot = 0; slot < 2; ++slot) {
    const std::vector<uint8_t>& blob = state_[slot].blob;
    if (!slotDirty_[slot]) continue;
    slotDirty_[slot] = false;
    if (blob.empty() && slot == 1) continue;  // the Engine has no way to forget a Patch B; Morph stays off
    if (blob.empty()) {
      llmsynth::schema::PatchBlob defaults;
      llmsynth::schema::setDefaults(defaults);
      std::memcpy(engine_.patchBuffer(0), &defaults, sizeof(defaults));
      engine_.loadPatch(0, static_cast<int>(sizeof(defaults)));
    } else {
      std::memcpy(engine_.patchBuffer(slot), blob.data(), blob.size());
      engine_.loadPatch(slot, static_cast<int>(blob.size()));
    }
  }
  // The host's Macro positions, not the Patch's stored ones, from the first sample.
  for (uint32_t id = kParamMacro1; id <= kParamMacro4; ++id) engine_.setMacro(static_cast<int>(id), static_cast<float>(param(id)), true);
  if (morphEngaged_ && engine_.morphEngage() == 0) engine_.morphPosition(static_cast<float>(param(kParamMorphPosition)), true);
  if (snapGain_) {
    snapGain_ = false;
    applyParam(kParamOutputVolume);
    gain_ = gainTarget_;
  }
}
void Instrument::seed(uint32_t seed) { engine_.seed(seed); }

void Instrument::setEngineParam(int id, float value) {
  if (activated_ && std::isfinite(value)) engine_.setParam(id, value);
}

void Instrument::noteOn(int note, int velocity) {
  if (note < 0 || note > 127) return;
  pedalHeld_[note] = false;
  engine_.noteOn(note, std::clamp(velocity, 1, 127));
}

void Instrument::noteOff(int note) {
  if (note < 0 || note > 127) return;
  if (sustain_) {
    pedalHeld_[note] = true;
    return;
  }
  engine_.noteOff(note);
}

void Instrument::allNotesOff() {
  std::fill(std::begin(pedalHeld_), std::end(pedalHeld_), false);
  engine_.allNotesOff();
}

void Instrument::pitchBend(double value) { engine_.pitchBend(static_cast<float>(std::clamp(value, -1.0, 1.0))); }
void Instrument::modWheel(double value) { engine_.modWheel(static_cast<float>(std::clamp(value, 0.0, 1.0))); }
void Instrument::transport(bool play) { engine_.transport(play); }
void Instrument::setLatch(bool on) { engine_.setLatch(on); }

void Instrument::reset() {
  allNotesOff();
  sustain_ = false;
  engine_.pitchBend(0.0f);
  engine_.modWheel(0.0f);
}

void Instrument::releasePedal() {
  for (int n = 0; n < 128; ++n) {
    if (!pedalHeld_[n]) continue;
    pedalHeld_[n] = false;
    engine_.noteOff(n);
  }
}

void Instrument::setMidiBindings(const int (&cc)[kMidiTargets]) {
  bool taken[128] = {};
  for (int i = 0; i < kMidiTargets; ++i) {
    const bool usable = cc[i] >= 0 && cc[i] <= 127 && !reservedCc(cc[i]) && !taken[cc[i]];
    if (usable) taken[cc[i]] = true;
    bindings_[i].store(usable ? cc[i] : -1, std::memory_order_relaxed);
  }
}

void Instrument::armLearn(int target) { learning_.store(target >= 0 && target < kMidiTargets ? target : -1, std::memory_order_relaxed); }

bool Instrument::takeLearnEvent(LearnEvent& out) {
  const uint32_t e = learnEvent_.exchange(0, std::memory_order_acquire);
  if (e == 0) return false;
  out = {static_cast<int>(e >> 16 & 0xFF), static_cast<int>(e & 0xFF), (e & (1u << 30)) != 0};
  return true;
}

// A CC. Learn first (it explains a reserved CC and takes any other), then the fixed ones, then the bound ones through pickup.
int Instrument::control(int cc, int value) {
  const int armed = learning_.load(std::memory_order_relaxed);
  if (armed >= 0) {
    const bool reserved = reservedCc(cc);
    learnEvent_.store(1u << 31 | (reserved ? 1u << 30 : 0u) | static_cast<uint32_t>(armed) << 16 | static_cast<uint32_t>(cc), std::memory_order_release);
    if (!reserved) {
      learning_.store(-1, std::memory_order_relaxed);
      for (Pickup& p : pickup_)
        if (p.cc == cc) p = Pickup();
      // The controller's position is kept for the binding the settings will make, so that it is picked up from here, not from nowhere.
      pickup_[armed] = Pickup{cc, true, false, static_cast<double>(value) / 127.0, 0.0};
      return -1;
    }
  }
  if (cc == 1) {
    engine_.modWheel(static_cast<float>(value) / 127.0f);
    return -1;
  }
  if (cc == 64) {
    const bool down = value >= 64;
    if (sustain_ && !down) releasePedal();
    sustain_ = down;
    return -1;
  }
  if (cc == 120 || cc == 123) {
    allNotesOff();
    return -1;
  }
  if (reservedCc(cc)) return -1;
  int target = -1;
  for (int i = 0; i < kMidiTargets && target < 0; ++i)
    if (bindings_[i].load(std::memory_order_relaxed) == cc) target = i;
  if (target < 0) return -1;
  Pickup& p = pickup_[target];
  if (p.cc != cc) p = Pickup{cc, false, false, 0.0, 0.0};  // a new binding starts from nowhere
  const double controller = static_cast<double>(value) / 127.0;
  const uint32_t id = target == kMorphTarget ? kParamMorphPosition : static_cast<uint32_t>(kParamMacro1 + target);
  const bool hadController = p.hasController;
  const double previous = p.controller;
  p.controller = controller;
  p.hasController = true;
  if (target == kMorphTarget && !(activated_ && engine_.morphEngaged())) {
    p.hasApplied = false;  // nothing moves and Morph is never engaged by a CC; the controller's position is noted
    return -1;
  }
  const double current = param(id);
  bool take = p.hasApplied && std::fabs(current - p.applied) < kPickupEpsilon;
  if (!take) take = hadController ? (previous - current) * (controller - current) <= 0.0 : std::fabs(controller - current) < kPickupEpsilon;
  if (!take) {
    p.hasApplied = false;
    return -1;
  }
  p.applied = controller;
  p.hasApplied = true;
  setParam(id, controller);
  return static_cast<int>(id);
}

int Instrument::midi(uint8_t status, uint8_t data1, uint8_t data2) {
  const int d1 = data1 & 0x7F, d2 = data2 & 0x7F;
  switch (status & 0xF0) {
    case 0x80: noteOff(d1); break;
    case 0x90:
      if (d2 == 0) noteOff(d1);
      else noteOn(d1, d2);
      break;
    case 0xE0: {  // pitch bend: 14 bits, centre 8192
      const int v = d1 | (d2 << 7);
      engine_.pitchBend(v >= 8192 ? static_cast<float>(v - 8192) / 8191.0f : static_cast<float>(v - 8192) / 8192.0f);
      break;
    }
    case 0xB0: return control(d1, d2);
    default: break;
  }
  return -1;
}

void Instrument::setClock(double tempoBpm, double beatPosition, bool running) {
  const float beat = static_cast<float>(std::fmod(beatPosition, static_cast<double>(llmsynth::PatternPlayer::kBeatWrap)));
  engine_.setClock(static_cast<float>(tempoBpm), beat, running);
}

void Instrument::useInternalClock() { engine_.useInternalClock(); }

void Instrument::render(float* left, float* right, int frames) {
  applyPendingState();
  while (frames > 0) {
    const int n = std::min(frames, llmsynth::kMaxBlockFrames);
    engine_.process(left, right, n);
    if (gain_ != 1.0f || gainTarget_ != 1.0f) {
      for (int i = 0; i < n; ++i) {
        gain_ += std::clamp(gainTarget_ - gain_, -gainStep_, gainStep_);
        left[i] *= gain_;
        right[i] *= gain_;
      }
    }
    float top = 0.0f;
    for (int i = 0; i < n; ++i) top = std::max(top, std::max(std::fabs(left[i]), std::fabs(right[i])));
    if (top > peak_.load(std::memory_order_relaxed)) peak_.store(top, std::memory_order_relaxed);
    left += n;
    right += n;
    frames -= n;
  }
  const llmsynth::PatternPlayer& pattern = engine_.pattern();
  voices_.store(engine_.activeVoices(), std::memory_order_relaxed);
  pattern_.store((pattern.running() ? 1 : 0) | (pattern.playing() ? 2 : 0) | (pattern.step() + 1) << 2, std::memory_order_relaxed);
}

Instrument::Status Instrument::status() {
  const int p = pattern_.load(std::memory_order_relaxed);
  return {voices_.load(std::memory_order_relaxed), peak_.exchange(0.0f, std::memory_order_relaxed), (p & 1) != 0, (p & 2) != 0, (p >> 2) - 1};
}

}  // namespace otomancer
