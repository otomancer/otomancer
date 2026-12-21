// The Plugin's settings (docs/plugin-midi.md): one JSON file, `settings.json`, in the per-user folder, apart from the web app's
// settings and shared by every instance and every Plugin host on the machine. The page owns what is in it (a JSON object, as the
// web app's settings are); the native side keeps the text, tells every instance's window when it changes, and reads the MIDI learn
// bindings out of it so that they apply with no window open.
//
// One SettingsFile exists per file in a process, shared by that process's instances. A thread looks at the file a few times a
// second for changes made by another process (or by hand) and applies them to every attached instrument; a write made here applies
// at once.
#pragma once
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <filesystem>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "instrument.h"

namespace otomancer {

class SettingsFile {
 public:
  // The settings of the per-user folder (`<userDataFolder>/settings.json`), shared by everyone in this process that asks. Where there
  // is no per-user folder the settings live in memory only.
  static std::shared_ptr<SettingsFile> shared();
  // For tests: one on a given file, shared the same way.
  static std::shared_ptr<SettingsFile> shared(const std::filesystem::path& file);
  ~SettingsFile();
  SettingsFile(const SettingsFile&) = delete;
  SettingsFile& operator=(const SettingsFile&) = delete;

  // The instrument takes the bindings now and with every change, until it is detached (before it is destroyed).
  void attach(Instrument* instrument);
  void detach(Instrument* instrument);

  // The file's text, a JSON object, or empty when there is none or it is damaged (not a JSON object). Any thread.
  std::string text() const;
  // Every change to the text, whoever made it, moves this on. Any thread.
  uint32_t revision() const { return revision_.load(std::memory_order_acquire); }
  // Writes `json` (a JSON object, at most kMaxBytes) as the file and applies its bindings to every attached instrument. Returns the
  // new revision, or 0 when it is refused or cannot be written (nothing then changes).
  static constexpr size_t kMaxBytes = 1u << 20;
  uint32_t put(const std::string& json);

  // The bindings a settings text holds (Macro 1-4, Morph position; -1 for none); the defaults when it has none.
  static void bindingsOf(const std::string& json, int (&cc)[Instrument::kMidiTargets]);

 private:
  explicit SettingsFile(std::filesystem::path file);
  struct Stamp {
    bool exists = false;
    int64_t time = 0;
    uint64_t size = 0;
    bool operator==(const Stamp& o) const { return exists == o.exists && time == o.time && size == o.size; }
  };
  Stamp stamp() const;
  void reload();             // the file changed behind our back
  void apply(const std::string& json);  // mutex_ held
  void watch();

  std::filesystem::path file_;
  mutable std::mutex mutex_;
  std::string text_;
  Stamp seen_;
  std::vector<Instrument*> instruments_;
  std::atomic<uint32_t> revision_{1};
  std::condition_variable stop_;
  bool stopping_ = false;
  std::thread thread_;
};

}  // namespace otomancer
