#include "ui_bridge.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <limits>
#include <thread>

#include "choc/text/choc_JSON.h"

#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#endif

namespace otomancer {

namespace fs = std::filesystem;

namespace {
using choc::value::Value;
using choc::value::ValueView;

constexpr double kNone = std::numeric_limits<double>::quiet_NaN();

bool number(const ValueView& v, double& out) {
  if (v.isInt()) out = static_cast<double>(v.getInt64());
  else if (v.isFloat()) out = v.getFloat64();
  else return false;
  return std::isfinite(out);
}
bool member(const ValueView& obj, const char* name, double& out) { return obj.hasObjectMember(name) && number(obj[name], out); }
bool integer(const ValueView& obj, const char* name, int lo, int hi, int& out) {
  double d;
  if (!member(obj, name, d) || d != std::floor(d) || d < lo || d > hi) return false;
  out = static_cast<int>(d);
  return true;
}

bool decodeBase64(std::string_view text, std::vector<uint8_t>& out) {
  auto digit = [](char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    return c == '+' ? 62 : c == '/' ? 63 : -1;
  };
  if (text.size() % 4 != 0) return false;
  out.clear();
  out.reserve(text.size() / 4 * 3);
  for (size_t i = 0; i < text.size(); i += 4) {
    int d[4];
    int pad = 0;
    for (int k = 0; k < 4; ++k) {
      const char c = text[i + k];
      if (c == '=' && i + 4 == text.size() && k >= 2) {
        d[k] = 0;
        ++pad;
      } else if ((d[k] = digit(c)) < 0 || pad > 0) {
        return false;
      }
    }
    const uint32_t v = static_cast<uint32_t>(d[0]) << 18 | static_cast<uint32_t>(d[1]) << 12 | static_cast<uint32_t>(d[2]) << 6 | static_cast<uint32_t>(d[3]);
    out.push_back(static_cast<uint8_t>(v >> 16));
    if (pad < 2) out.push_back(static_cast<uint8_t>(v >> 8));
    if (pad < 1) out.push_back(static_cast<uint8_t>(v));
  }
  return true;
}

std::string encodeBase64(const uint8_t* p, size_t n) {
  static const char kDigits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((n + 2) / 3 * 4);
  for (size_t i = 0; i < n; i += 3) {
    const uint32_t v = static_cast<uint32_t>(p[i]) << 16 | (i + 1 < n ? static_cast<uint32_t>(p[i + 1]) << 8 : 0u) | (i + 2 < n ? p[i + 2] : 0u);
    out += kDigits[v >> 18 & 63];
    out += kDigits[v >> 12 & 63];
    out += i + 1 < n ? kDigits[v >> 6 & 63] : '=';
    out += i + 2 < n ? kDigits[v & 63] : '=';
  }
  return out;
}

constexpr size_t kChunk = 1u << 20;       // a Library answer's lines are about this long
constexpr size_t kPerPoll = 2u << 20;     // and this much of them leaves per poll
constexpr size_t kMaxRunningBytes = 64u << 10;  // the most the instance keeps of the Generation in flight
constexpr size_t kMaxUndoBytes = 16u << 20;  // the most undo text the instance keeps

std::string line(Value& v) { return choc::json::toString(v); }
Value object(const char* type) {
  Value v = choc::value::createObject("");
  v.addMember("t", type);
  return v;
}
}  // namespace

// The keys requests of one instance: queued by the main thread, run one at a time by a worker thread that opens the vault itself (the
// OS keychain is reached from there only), answered into `done`. `epoch` moves on whenever the window changes, so an answer to a
// request of a window that is gone is never given to the next one (whose request ids start again).
struct UiBridge::KeyJobs {
  struct Job {
    int id;
    std::string op;
    std::string value;
    uint32_t epoch;
  };
  std::mutex mutex;
  std::condition_variable wake;
  std::deque<Job> jobs;
  std::vector<std::pair<uint32_t, std::string>> done;  // epoch, the line
  uint32_t epoch = 0;
  bool stop = false, busy = false, started = false;
  std::thread worker;

  void run() {
    KeyVault vault = KeyVault::openDefault();
    std::unique_lock<std::mutex> lock(mutex);
    for (;;) {
      wake.wait(lock, [&] { return stop || !jobs.empty(); });
      if (stop && jobs.empty()) return;  // what was queued is still done: a key saved just before the window closed is not lost
      Job job = std::move(jobs.front());
      jobs.pop_front();
      busy = true;
      lock.unlock();
      KeyVault::Reading r;
      bool ok = false;
      bool hasValue = false;
      if (job.op == "get") {
        r = vault.read();
        ok = r.ok;
        hasValue = ok && !r.text.empty();
      } else if (job.op == "put") {
        r = vault.write(job.value);
        ok = r.ok;
      } else if (job.op == "delete") {
        ok = vault.clear();
      }
      Value m = object("keysResult");
      m.addMember("id", job.id);
      m.addMember("ok", ok);
      m.addMember("value", hasValue ? Value(r.text) : Value());
      m.addMember("where", r.where == KeyVault::Where::Keychain ? "keychain" : r.where == KeyVault::Where::File ? "file" : "none");
      const std::string text = line(m);
      lock.lock();
      busy = false;
      if (job.epoch == epoch) done.emplace_back(job.epoch, text);
    }
  }
};

UiBridge::UiBridge(Instrument& instrument, Hooks hooks) : instrument_(instrument), hooks_(std::move(hooks)) {
  for (int i = 0; i < 5; ++i) seenParam_[i] = uiParam_[i] = kNone;
  settings_ = SettingsFile::shared();
  settings_->attach(&instrument_);
  seenSettings_ = settings_->revision();
}

#if defined(_WIN32)
namespace {
void moduleMarker() {}  // an address inside this module, for GetModuleHandleExW
}  // namespace
#endif

UiBridge::~UiBridge() {
  settings_->detach(&instrument_);
  if (!keyJobs_) return;
  bool idle;
  {
    std::lock_guard<std::mutex> lock(keyJobs_->mutex);
    keyJobs_->stop = true;
    idle = !keyJobs_->busy && keyJobs_->jobs.empty();
  }
  keyJobs_->wake.notify_all();
  // A worker waiting on the keychain (a locked keyring waiting for a password) is not waited for: it ends by itself, holding the state alive.
  if (idle) {
    keyJobs_->worker.join();
  } else {
#if defined(_WIN32)
    // The worker may stay blocked in a Credential Manager call (or wait for the keys' mutex) after the host has unloaded the Plugin, and
    // would then run unmapped code: the module stays loaded until the process ends, as the window's does (webview2_window.cpp).
    HMODULE ignored = nullptr;
    GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&moduleMarker), &ignored);
#endif
    keyJobs_->worker.detach();
  }
}

// The settings file as the page reads and writes it (web/src/engine/pluginSettings.ts): `get`, answered by `settingsResult` with the
// stored object (null where there is none), and `put` of a whole object, which every instance applies. Either is answered with the
// request's `id`.
void UiBridge::settingsRequest(const ValueView& v) {
  int id;
  if (!integer(v, "id", 0, std::numeric_limits<int>::max(), id) || !v.hasObjectMember("op") || !v["op"].isString()) return;  // nobody to answer
  const std::string_view op = v["op"].getString();
  bool ok = false;
  std::string text;
  if (op == "get") {
    text = settings_->text();
    seenSettings_ = settings_->revision();
    ok = true;
  } else if (op == "put" && v.hasObjectMember("value") && v["value"].isObject()) {
    const uint32_t revision = settings_->put(choc::json::toString(v["value"]));
    if (revision != 0) {
      seenSettings_ = revision;  // the window made this change itself
      text = settings_->text();
      ok = true;
    }
  }
  outbox_.push_back("{\"t\":\"settingsResult\",\"id\":" + std::to_string(id) + ",\"ok\":" + (ok ? "true" : "false") + ",\"value\":" + (text.empty() ? "null" : text) + "}");
}

// A request about the provider keys (web/src/engine/pluginKeys.ts): `get` the keys object, `put` it whole, or `delete` it; answered by
// `keysResult` with the request's `id`. The keys object is the text the page keeps; it is never read or logged here.
void UiBridge::keysRequest(const ValueView& v) {
  int id;
  if (!integer(v, "id", 0, std::numeric_limits<int>::max(), id) || !v.hasObjectMember("op") || !v["op"].isString()) return;  // nobody to answer
  const std::string op(v["op"].getString());
  constexpr size_t kMaxKeysBytes = 256 * 1024;
  const bool put = op == "put";
  const bool valid = op == "get" || op == "delete" || (put && v.hasObjectMember("value") && v["value"].isString() && v["value"].getString().size() <= kMaxKeysBytes);
  if (!valid) {
    outbox_.push_back("{\"t\":\"keysResult\",\"id\":" + std::to_string(id) + ",\"ok\":false,\"value\":null,\"where\":\"none\"}");
    return;
  }
  if (!keyJobs_) keyJobs_ = std::make_shared<KeyJobs>();
  const std::shared_ptr<KeyJobs> jobs = keyJobs_;
  {
    std::lock_guard<std::mutex> lock(jobs->mutex);
    jobs->jobs.push_back({id, op, put ? std::string(v["value"].getString()) : std::string(), jobs->epoch});
    if (!jobs->started) {
      jobs->started = true;
      jobs->worker = std::thread([jobs] { jobs->run(); });
    }
  }
  jobs->wake.notify_all();
}

void UiBridge::addMorph(Value& message) const {
  Value morph = choc::value::createObject("");
  morph.addMember("engaged", instrument_.morphEngaged());
  const std::string json = instrument_.patchJson(1);
  morph.addMember("json", json.empty() ? Value() : Value(json));
  message.addMember("morph", morph);
}

void UiBridge::libraryReply(int id, bool ok) {
  Value m = object("libraryResult");
  m.addMember("id", id);
  m.addMember("ok", ok);
  libraryOut_.push_back(line(m));
}

// One request from the page's Library (web/src/library/plugin-storage.ts), answered by `libraryResult` with the same `id`.
void UiBridge::libraryRequest(const ValueView& v) {
  int id;
  if (!integer(v, "id", 0, std::numeric_limits<int>::max(), id) || !v.hasObjectMember("op") || !v["op"].isString()) return;  // nobody to answer
  if (v["op"].getString() == "export") {  // a file for the user: the webview has no download of its own
    const fs::path file = v.hasObjectMember("name") && v["name"].isString() && v.hasObjectMember("text") && v["text"].isString()
                              ? saveExport(v["name"].getString(), v["text"].getString())
                              : fs::path();
    if (file.empty()) return libraryReply(id, false);
    Value m = object("libraryResult");
    m.addMember("id", id);
    m.addMember("ok", true);
    m.addMember("value", file.string());
    libraryOut_.push_back(line(m));
    return;
  }
  if (!library_) {
    if (userDataFolder().empty()) return libraryReply(id, false);  // no home: no per-user folder
    library_ = std::make_unique<LibraryFolder>(LibraryFolder::defaultRoot());
  }
  const std::string_view op = v["op"].getString();
  const std::string store = v.hasObjectMember("store") && v["store"].isString() ? std::string(v["store"].getString()) : std::string();
  if (op == "getAll") {
    auto stored = library_->getAll(store);
    if (!stored.ok) return libraryReply(id, false);
    for (const std::string& name : stored.damaged) std::fprintf(stderr, "Otomancer: the Library file %s is damaged and was skipped\n", name.c_str());
    // The files' own text goes out as it is: only the wrapper is built here.
    auto head = [&](bool done) {
      return std::string("{\"t\":\"libraryResult\",\"id\":") + std::to_string(id) + ",\"ok\":true,\"done\":" + (done ? "true" : "false") + ",\"items\":[";
    };
    std::string chunk;
    bool first = true;
    for (const std::string& item : stored.items) {
      if (!first && chunk.size() + item.size() > kChunk) {
        libraryOut_.push_back(head(false) + chunk + "]}");
        chunk.clear();
        first = true;
      }
      chunk += first ? "" : ",";
      chunk += item;
      first = false;
    }
    Value damaged = choc::value::createEmptyArray();
    for (const std::string& name : stored.damaged) damaged.addArrayElement(name);
    libraryOut_.push_back(head(true) + chunk + "],\"damaged\":" + choc::json::toString(damaged) + "}");
  } else if (op == "put") {
    libraryReply(id, v.hasObjectMember("value") && v["value"].isObject() && v["value"].hasObjectMember("id") && v["value"]["id"].isString() &&
                         library_->put(store, v["value"]["id"].getString(), choc::json::toString(v["value"])));
  } else if (op == "delete") {
    libraryReply(id, v.hasObjectMember("key") && v["key"].isString() && library_->remove(store, v["key"].getString()));
  } else if (op == "deleteMany") {
    bool ok = v.hasObjectMember("keys") && v["keys"].isArray();
    for (uint32_t i = 0; ok && i < v["keys"].size(); ++i) ok = v["keys"][i].isString() && library_->remove(store, v["keys"][i].getString());
    libraryReply(id, ok);
  } else if (op == "clear") {
    libraryReply(id, library_->clear(store));
  } else if (op == "getFavourites") {
    std::string json;
    const bool found = library_->readFavourites(json);
    libraryOut_.push_back("{\"t\":\"libraryResult\",\"id\":" + std::to_string(id) + ",\"ok\":true,\"value\":" + (found ? json : "null") + "}");
  } else if (op == "putFavourites") {
    libraryReply(id, v.hasObjectMember("value") && v["value"].isArray() && library_->writeFavourites(choc::json::toString(v["value"])));
  } else {
    libraryReply(id, false);
  }
}

bool UiBridge::push(const Command& c) {
  const uint32_t head = head_.load(std::memory_order_relaxed);
  if (head - tail_.load(std::memory_order_acquire) >= kQueueSize) return false;  // the audio thread is not draining: drop, never wait
  queue_[head & (kQueueSize - 1)] = c;
  head_.store(head + 1, std::memory_order_release);
  return true;
}

void UiBridge::release() {
  for (int n = 0; n < 128; ++n)
    if (held_[n] && push({Command::NoteOff, n, 0.0})) held_[n] = false;
  if (latched_ && push({Command::Latch, 0, 0.0})) latched_ = false;
  if (moving_ && push({Command::GestureEnd, 0, 0.0})) moving_ = false;
}

void UiBridge::newKeysEpoch() {
  if (!keyJobs_) return;
  std::lock_guard<std::mutex> lock(keyJobs_->mutex);
  ++keyJobs_->epoch;
  keyJobs_->done.clear();
}

void UiBridge::closed() {
  release();
  instrument_.armLearn(-1);
  helloSeen_ = false;
  outbox_.clear();
  libraryOut_.clear();
  library_.reset();
  newKeysEpoch();
  if (hooks_.requestFlush) hooks_.requestFlush();
}

void UiBridge::drain(ParamMoved moved, Released released, void* context) {
  uint32_t tail = tail_.load(std::memory_order_relaxed);
  const uint32_t head = head_.load(std::memory_order_acquire);
  for (; tail != head; ++tail) {
    const Command& c = queue_[tail & (kQueueSize - 1)];
    switch (c.kind) {
      case Command::NoteOn: instrument_.noteOn(c.a, static_cast<int>(c.value)); break;
      case Command::NoteOff: instrument_.noteOff(c.a); break;
      case Command::AllNotesOff: instrument_.allNotesOff(); break;
      case Command::PitchBend: instrument_.pitchBend(c.value); break;
      case Command::ModWheel: instrument_.modWheel(c.value); break;
      case Command::Transport: instrument_.transport(c.a != 0); break;
      case Command::Latch: instrument_.setLatch(c.a != 0); break;
      case Command::Capture: instrument_.captureNow(); break;
      case Command::EngineParam: instrument_.setEngineParam(c.a, static_cast<float>(c.value)); break;
      case Command::Param:
        instrument_.setParam(static_cast<uint32_t>(c.a), c.value);
        if (moved) moved(context, static_cast<uint32_t>(c.a), c.value);
        break;
      case Command::GestureEnd:
        if (released) released(context);
        break;
    }
  }
  tail_.store(tail, std::memory_order_release);
}

void UiBridge::fromUi(std::string_view text) {
  try {
    const Value v = choc::json::parse(text);
    if (!v.isObject() || !v.hasObjectMember("t") || !v["t"].isString()) return;
    const std::string_view type = v["t"].getString();
    double d;
    int n;
    if (type == "hello") {
      release();  // a new page holds nothing: whatever the last one held is let go
      newKeysEpoch();  // and its requests are not the last page's
      helloSeen_ = true;
      seenRevision_ = instrument_.revision();
      for (int i = 0; i < 5; ++i) {
        seenParam_[i] = instrument_.param(static_cast<uint32_t>(i));
        uiParam_[i] = kNone;
      }
      seenStatus_ = Status();
      instrument_.armLearn(-1);  // a new page is not learning
      for (Instrument::LearnEvent stale; instrument_.takeLearnEvent(stale);) {}
      seenSettings_ = settings_->revision();
      Instrument::Frozen stale;
      while (instrument_.takeCapture(stale)) {}  // an answer the last window never took is not this one's
      Value state = object("state");
      const std::string json = instrument_.patchJson(0);
      state.addMember("json", json.empty() ? Value() : Value(json));
      Value macros = choc::value::createEmptyArray();
      for (int i = 0; i < 4; ++i) macros.addArrayElement(seenParam_[i]);
      state.addMember("macros", macros);
      state.addMember("morphPosition", seenParam_[4]);
      addMorph(state);
      if (!undo_.empty()) state.addMember("undo", undo_);
      if (!running_.empty()) {
        state.addMember("interrupted", running_);  // the last window went away in the middle of a Generation: told once
        running_.clear();
      }
      outbox_.push_back(line(state));
    } else if (type == "noteOn") {
      int velocity;
      if (integer(v, "note", 0, 127, n) && integer(v, "velocity", 1, 127, velocity) && push({Command::NoteOn, n, static_cast<double>(velocity)})) held_[n] = true;
    } else if (type == "noteOff") {
      if (integer(v, "note", 0, 127, n) && push({Command::NoteOff, n, 0.0})) held_[n] = false;
    } else if (type == "allNotesOff") {
      if (push({Command::AllNotesOff, 0, 0.0}))
        for (bool& held : held_) held = false;
    } else if (type == "pitchBend") {
      if (member(v, "value", d)) push({Command::PitchBend, 0, d});
    } else if (type == "modWheel") {
      if (member(v, "value", d)) push({Command::ModWheel, 0, d});
    } else if (type == "transport" || type == "latch") {
      const char* key = type == "transport" ? "play" : "on";
      if (v.hasObjectMember(key) && v[key].isBool() && push({type == "transport" ? Command::Transport : Command::Latch, v[key].getBool() ? 1 : 0, 0.0}) && type == "latch")
        latched_ = v[key].getBool();
    } else if (type == "macro" || type == "morphPosition") {
      int id = kParamMorphPosition;
      if (type == "macro" && !integer(v, "index", 0, 3, id)) return;
      if (!member(v, "value", d)) return;
      const double value = std::clamp(d, 0.0, 1.0);
      // The audio side is the only writer of a parameter (instrument.h): queue the move, and remember it as the window's own.
      if (!push({Command::Param, id, value})) return;
      uiParam_[id] = value;
      pushedAt_[id] = head_.load(std::memory_order_relaxed);
      moving_ = true;
      if (hooks_.requestFlush) hooks_.requestFlush();
    } else if (type == "param") {
      // An engine parameter the editor moved (its number in the Patch schema): it sounds at once. The Patch itself reaches the
      // instance, for the project, with the `loadPatch` that ends the edit.
      if (integer(v, "id", 0, 4095, n) && member(v, "value", d)) push({Command::EngineParam, n, d});
    } else if (type == "capture") {
      // The audio thread freezes the blend; the answer is `captured`, from `poll`.
      if (push({Command::Capture, 0, 0.0})) {
        if (hooks_.requestFlush) hooks_.requestFlush();
      } else {
        Value m = object("captured");
        m.addMember("ok", false);
        outbox_.push_back(line(m));
      }
    } else if (type == "undo") {
      if (v.hasObjectMember("data") && v["data"].isString() && v["data"].getString().size() <= kMaxUndoBytes) undo_ = std::string(v["data"].getString());
    } else if (type == "running") {
      // The window's Generation in flight, as one opaque text, or null when there is none (it ended).
      if (v.hasObjectMember("data") && v["data"].isString() && v["data"].getString().size() <= kMaxRunningBytes) running_ = std::string(v["data"].getString());
      else if (v.hasObjectMember("data") && v["data"].isVoid()) running_.clear();
    } else if (type == "gestureEnd") {
      if (push({Command::GestureEnd, 0, 0.0})) moving_ = false;
      if (hooks_.requestFlush) hooks_.requestFlush();
    } else if (type == "morphEngage" || type == "morphLeave") {
      if (instrument_.setMorphEngaged(type == "morphEngage") && hooks_.markDirty) hooks_.markDirty();
    } else if (type == "library") {
      libraryRequest(v);
    } else if (type == "settings") {
      settingsRequest(v);
    } else if (type == "keys") {
      keysRequest(v);
    } else if (type == "learn") {
      // Arms MIDI learn for a target (0-3 Macros, 4 the Morph position); null cancels. The CC that arrives is told in `learned`.
      if (v.hasObjectMember("target") && v["target"].isVoid()) instrument_.armLearn(-1);
      else if (integer(v, "target", 0, Instrument::kMidiTargets - 1, n)) instrument_.armLearn(n);
    } else if (type == "loadPatch") {
      int slot;
      if (!integer(v, "slot", 0, 1, slot) || !v.hasObjectMember("blob") || !v["blob"].isString()) return;
      std::vector<uint8_t> blob;
      if (!decodeBase64(v["blob"].getString(), blob)) return;
      const std::string json = v.hasObjectMember("json") && v["json"].isString() ? std::string(v["json"].getString()) : std::string();
      std::string names[4];
      const char* raw[4] = {nullptr, nullptr, nullptr, nullptr};
      if (v.hasObjectMember("macroNames") && v["macroNames"].isArray())
        for (uint32_t i = 0; i < 4 && i < v["macroNames"].size(); ++i)
          if (v["macroNames"][i].isString()) raw[i] = (names[i] = std::string(v["macroNames"][i].getString())).c_str();
      const uint32_t before = instrument_.revision();
      if (!instrument_.setPatch(slot, blob.data(), blob.size(), json, raw)) return;
      // The window made this change itself. A Patch B from it must not hide a Patch A the Plugin host loaded since the last poll.
      if (slot == 0 || before == seenRevision_) seenRevision_ = instrument_.revision();
      if (slot == 0)  // the Plugin host's Macro positions stand (docs/plugin-parameters.md): tell the window, whatever the Patch stores
        for (int i = 0; i < 4; ++i) seenParam_[i] = uiParam_[i] = kNone;
      if (hooks_.markDirty) hooks_.markDirty();
      if (slot == 0 && hooks_.macroNames) hooks_.macroNames(names);
    }
  } catch (const std::exception&) {
    // not JSON, or not the shape asked for: ignored
  }
}

std::vector<std::string> UiBridge::poll() {
  std::vector<std::string> out = std::move(outbox_);
  outbox_.clear();
  for (size_t sent = 0; !libraryOut_.empty() && sent < kPerPoll; libraryOut_.pop_front()) {
    sent += libraryOut_.front().size();
    out.push_back(std::move(libraryOut_.front()));
  }
  if (keyJobs_) {
    std::lock_guard<std::mutex> lock(keyJobs_->mutex);
    for (auto& answer : keyJobs_->done) out.push_back(std::move(answer.second));
    keyJobs_->done.clear();
  }
  if (library_ && library_->changedByOthers()) out.push_back("{\"t\":\"libraryChanged\"}");
  if (!helloSeen_) return out;

  // A Patch the window did not send itself: the Plugin host's browser, project or preset.
  const uint32_t revision = instrument_.revision();
  if (revision != seenRevision_) {
    seenRevision_ = revision;
    const std::string json = instrument_.patchJson(0);
    Value m = object("patch");
    m.addMember("json", json.empty() ? Value() : Value(json));
    Value macros = choc::value::createEmptyArray();
    for (int i = 0; i < 4; ++i) macros.addArrayElement(instrument_.param(static_cast<uint32_t>(i)));
    m.addMember("macros", macros);
    m.addMember("morphPosition", instrument_.param(kParamMorphPosition));
    addMorph(m);
    out.push_back(line(m));
  }
  if (settings_->revision() != seenSettings_) {  // another instance (or process) changed the settings
    seenSettings_ = settings_->revision();
    const std::string text = settings_->text();
    out.push_back("{\"t\":\"settingsChanged\",\"value\":" + (text.empty() ? std::string("null") : text) + "}");
  }
  Instrument::LearnEvent learned;
  if (instrument_.takeLearnEvent(learned)) {
    Value m = object("learned");
    m.addMember("target", learned.target);
    m.addMember("cc", learned.cc);
    m.addMember("reserved", learned.reserved);
    out.push_back(line(m));
  }
  Instrument::Frozen frozen;
  if (instrument_.takeCapture(frozen)) {
    Value m = object("captured");
    m.addMember("ok", frozen.ok);
    if (frozen.ok) {
      m.addMember("patch", encodeBase64(reinterpret_cast<const uint8_t*>(&frozen.blob), sizeof(frozen.blob)));
      m.addMember("side", frozen.side);
      Value dropped = choc::value::createEmptyArray();
      for (int i = 0; i < 4; ++i) dropped.addArrayElement(frozen.dropped[i]);
      m.addMember("dropped", dropped);
    }
    out.push_back(line(m));
  }
  const uint32_t tail = tail_.load(std::memory_order_acquire);
  for (int i = 0; i < 5; ++i) {
    if (static_cast<int32_t>(tail - pushedAt_[i]) < 0) continue;  // the window's own move has not arrived yet
    const double value = instrument_.param(static_cast<uint32_t>(i));
    if (value == seenParam_[i]) continue;
    seenParam_[i] = value;
    const bool own = value == uiParam_[i];
    uiParam_[i] = kNone;
    if (own) continue;
    Value m = object(i < 4 ? "macro" : "morphPosition");
    if (i < 4) m.addMember("index", i);
    m.addMember("value", value);
    out.push_back(line(m));
  }
  const Instrument::Status s = instrument_.status();
  const double peak = std::round(static_cast<double>(s.peak) * 1000.0) / 1000.0;
  if (s.voices != seenStatus_.voices || peak != seenStatus_.peak || s.running != seenStatus_.running || s.playing != seenStatus_.playing || s.step != seenStatus_.step) {
    seenStatus_ = {s.voices, peak, s.running, s.playing, s.step};
    Value m = object("status");
    m.addMember("activeVoices", s.voices);
    m.addMember("peak", peak);
    Value pattern = choc::value::createObject("");
    pattern.addMember("running", s.running);
    pattern.addMember("playing", s.playing);
    pattern.addMember("step", s.step);
    m.addMember("pattern", pattern);
    out.push_back(line(m));
  }
  return out;
}

}  // namespace otomancer
