#include "settings_file.h"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <exception>
#include <fstream>
#include <map>
#include <sstream>
#include <system_error>

#include "choc/text/choc_JSON.h"
#include "library_folder.h"

#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

namespace otomancer {

namespace fs = std::filesystem;

namespace {
constexpr auto kLook = std::chrono::milliseconds(250);  // how often the file is looked at for another process's change
constexpr int kMorphTarget = Instrument::kMidiTargets - 1;

std::mutex g_mutex;
std::map<std::string, std::weak_ptr<SettingsFile>>& registry() {
  static std::map<std::string, std::weak_ptr<SettingsFile>> r;
  return r;
}

bool isObject(const std::string& text) {
  try {
    return choc::json::parse(text).isObject();
  } catch (const std::exception&) {
    return false;
  }
}

// The file's text if it is a JSON object, else empty (missing, unreadable or damaged: the defaults, until it is written again).
// `opened` (if given) says whether the file could be opened at all: on Windows a file another process is replacing may refuse it for a
// moment, which is no reason to forget the settings.
std::string readObject(const fs::path& file, bool* opened = nullptr) {
  std::ifstream in(file, std::ios::binary);
  if (opened) *opened = in.is_open();
  std::ostringstream all;
  all << in.rdbuf();
  return in && isObject(all.str()) ? all.str() : std::string();
}
}  // namespace

std::shared_ptr<SettingsFile> SettingsFile::shared() {
  const fs::path folder = userDataFolder();
  return shared(folder.empty() ? fs::path() : folder / "settings.json");
}

std::shared_ptr<SettingsFile> SettingsFile::shared(const fs::path& file) {
  const std::lock_guard<std::mutex> lock(g_mutex);
  auto& slot = registry()[file.string()];
  if (auto existing = slot.lock()) return existing;
  std::shared_ptr<SettingsFile> made(new SettingsFile(file));
  slot = made;
  return made;
}

SettingsFile::SettingsFile(fs::path file) : file_(std::move(file)) {
  if (!file_.empty()) {
    text_ = readObject(file_);
    seen_ = stamp();
    thread_ = std::thread([this] { watch(); });
  }
}

SettingsFile::~SettingsFile() {
  {
    const std::lock_guard<std::mutex> lock(mutex_);
    stopping_ = true;
  }
  stop_.notify_all();
  if (thread_.joinable()) thread_.join();
  const std::lock_guard<std::mutex> lock(g_mutex);
  auto& r = registry();
  const auto it = r.find(file_.string());
  if (it != r.end() && it->second.expired()) r.erase(it);
}

SettingsFile::Stamp SettingsFile::stamp() const {
  Stamp s;
  std::error_code error;
  const auto time = fs::last_write_time(file_, error);
  if (error) return s;
  const auto size = fs::file_size(file_, error);
  if (error) return s;
  s.exists = true;
  s.time = static_cast<int64_t>(time.time_since_epoch().count());
  s.size = size;
  return s;
}

void SettingsFile::bindingsOf(const std::string& json, int (&cc)[Instrument::kMidiTargets]) {
  std::copy(std::begin(Instrument::kDefaultMidiBindings), std::end(Instrument::kDefaultMidiBindings), cc);
  if (json.empty()) return;
  try {
    const choc::value::Value v = choc::json::parse(json);
    if (!v.isObject() || !v.hasObjectMember("midiBindings") || !v["midiBindings"].isArray()) return;
    const auto& list = v["midiBindings"];
    for (int i = 0; i < Instrument::kMidiTargets; ++i) {
      cc[i] = -1;
      if (static_cast<uint32_t>(i) >= list.size()) continue;
      const auto& entry = list[static_cast<uint32_t>(i)];
      if (!entry.isInt() && !entry.isFloat()) continue;
      const double d = entry.isInt() ? static_cast<double>(entry.getInt64()) : entry.getFloat64();
      if (d >= 0.0 && d <= 127.0 && d == std::floor(d)) cc[i] = static_cast<int>(d);  // anything else is no binding (a hand-edited file may hold anything)
    }
    // Bindings saved before Morph existed have four entries: the Morph position gets its default CC if it is free.
    if (list.size() == kMorphTarget && std::find(cc, cc + kMorphTarget, Instrument::kDefaultMidiBindings[kMorphTarget]) == cc + kMorphTarget) cc[kMorphTarget] = Instrument::kDefaultMidiBindings[kMorphTarget];
  } catch (const std::exception&) {
    std::copy(std::begin(Instrument::kDefaultMidiBindings), std::end(Instrument::kDefaultMidiBindings), cc);
  }
}

void SettingsFile::apply(const std::string& json) {
  int cc[Instrument::kMidiTargets];
  bindingsOf(json, cc);
  for (Instrument* i : instruments_) i->setMidiBindings(cc);
}

void SettingsFile::attach(Instrument* instrument) {
  const std::lock_guard<std::mutex> lock(mutex_);
  instruments_.push_back(instrument);
  int cc[Instrument::kMidiTargets];
  bindingsOf(text_, cc);
  instrument->setMidiBindings(cc);
}

void SettingsFile::detach(Instrument* instrument) {
  const std::lock_guard<std::mutex> lock(mutex_);
  instruments_.erase(std::remove(instruments_.begin(), instruments_.end(), instrument), instruments_.end());
}

std::string SettingsFile::text() const {
  const std::lock_guard<std::mutex> lock(mutex_);
  return text_;
}

uint32_t SettingsFile::put(const std::string& json) {
  if (json.size() > kMaxBytes || !isObject(json)) return 0;
  const std::lock_guard<std::mutex> lock(mutex_);
  if (!file_.empty()) {
    // Written aside and renamed, so that no other instance or process ever reads half a file.
    static std::atomic<unsigned> counter{0};
#if defined(_WIN32)
    const int process = _getpid();
#else
    const int process = static_cast<int>(getpid());
#endif
    std::error_code error;
    fs::create_directories(file_.parent_path(), error);
    const fs::path aside = file_.parent_path() / ("." + file_.filename().string() + "." + std::to_string(process) + "." + std::to_string(counter++) + ".tmp");
    {
      std::ofstream out(aside, std::ios::binary);
      out.write(json.data(), static_cast<std::streamsize>(json.size()));
      if (!out.flush()) error = std::make_error_code(std::errc::io_error);
    }
    if (!error) renameReplacing(aside, file_, error);
    if (error) {
      fs::remove(aside, error);
      return 0;
    }
    seen_ = stamp();
  }
  text_ = json;
  apply(text_);
  return revision_.fetch_add(1, std::memory_order_release) + 1;
}

void SettingsFile::reload() {
  const Stamp now = stamp();
  const std::lock_guard<std::mutex> lock(mutex_);
  if (now == seen_) return;
  bool opened = true;
  const std::string next = now.exists ? readObject(file_, &opened) : std::string();
  if (!opened) return;  // refused for the moment: the next look tries again, and the settings stay as they are
  seen_ = now;
  if (next == text_) return;
  text_ = next;
  apply(text_);
  revision_.fetch_add(1, std::memory_order_release);
}

void SettingsFile::watch() {
  std::unique_lock<std::mutex> lock(mutex_);
  while (!stopping_) {
    if (stop_.wait_for(lock, kLook, [this] { return stopping_; })) break;
    lock.unlock();
    reload();
    lock.lock();
  }
}

}  // namespace otomancer
