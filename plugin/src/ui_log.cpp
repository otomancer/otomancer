#include "ui_log.h"

#include <chrono>
#include <algorithm>
#include <atomic>
#include <cstdarg>
#include <cstdlib>
#include <functional>
#include <vector>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <fstream>
#include <mutex>
#include <string>
#include <system_error>
#include <thread>

#include "library_folder.h"  // userDataFolder

#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#elif defined(__linux__)
#include <sys/syscall.h>
#include <unistd.h>
#else
#include <unistd.h>
#endif
#if defined(__APPLE__)
#include <mach-o/dyld.h>
#endif
#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/file.h>
#endif

namespace otomancer {

namespace fs = std::filesystem;

namespace {

constexpr size_t kLongestLine = 2000;
constexpr int64_t kLimitedEveryMs = 1000;

// A line kept for the next `uiLog` (see uiLogFromAnyThread): a slot is claimed with one atomic exchange, so no thread waits for another.
constexpr size_t kSlots = 64;
struct Slot {
  std::atomic<int> state{0};  // 0 free, 1 being written, 2 ready to be written to the file
  int64_t ms = 0;
  unsigned long thread = 0;
  char text[240];
};
Slot* slots() {
  static Slot s[kSlots];
  return s;
}
std::atomic<unsigned>& nextSlot() {
  static std::atomic<unsigned> n{0};
  return n;
}

struct Limited {
  std::string key;
  int64_t lastMs = 0;
  unsigned suppressed = 0;
};
std::vector<Limited>& limited() {
  static std::vector<Limited> v;
  return v;
}

int64_t nowMs() {
  using namespace std::chrono;
  return duration_cast<milliseconds>(system_clock::now().time_since_epoch()).count();
}

std::mutex& lock() {
  static std::mutex m;
  return m;
}
fs::path& named() {
  static fs::path p;
  return p;
}

unsigned long processId() {
#if defined(_WIN32)
  return GetCurrentProcessId();
#else
  return static_cast<unsigned long>(getpid());
#endif
}

unsigned long threadId() {
#if defined(_WIN32)
  return GetCurrentThreadId();
#elif defined(__linux__)
  return static_cast<unsigned long>(syscall(SYS_gettid));
#else
  return static_cast<unsigned long>(std::hash<std::thread::id>{}(std::this_thread::get_id()));
#endif
}

std::string executableName() {
  try {
#if defined(_WIN32)
    wchar_t path[1024] = {};
    const DWORD n = GetModuleFileNameW(nullptr, path, 1024);
    if (n == 0 || n >= 1024) return "?";
    const std::u8string name = fs::path(path).filename().u8string();
    return std::string(name.begin(), name.end());
#elif defined(__linux__)
    return fs::read_symlink("/proc/self/exe").filename().string();
#elif defined(__APPLE__)
    char path[4096] = {};
    uint32_t size = sizeof path;
    if (_NSGetExecutablePath(path, &size) != 0) return "?";
    return fs::path(path).filename().string();
#else
    return "?";
#endif
  } catch (...) {
    return "?";
  }
}

std::string timestamp(int64_t ms) {
  const std::time_t seconds = static_cast<std::time_t>(ms / 1000);
  std::tm parts{};
#if defined(_WIN32)
  gmtime_s(&parts, &seconds);
#else
  gmtime_r(&seconds, &parts);
#endif
  char text[96];
  std::snprintf(text, sizeof text, "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ", parts.tm_year + 1900, parts.tm_mon + 1, parts.tm_mday, parts.tm_hour, parts.tm_min,
                parts.tm_sec, static_cast<int>(ms % 1000));
  return text;
}

std::string timestamp() { return timestamp(nowMs()); }

// The longest prefix of `text` (length `n`) that ends between two UTF-8 characters.
size_t utf8Boundary(const char* text, size_t n) {
  size_t i = n;
  while (i > 0 && (static_cast<unsigned char>(text[i - 1]) & 0xC0) == 0x80) --i;  // back over continuation bytes to the lead byte
  if (i == 0) return 0;
  const unsigned char lead = static_cast<unsigned char>(text[i - 1]);
  const size_t need = lead < 0x80 ? 1 : (lead >> 5) == 0x6 ? 2 : (lead >> 4) == 0xE ? 3 : (lead >> 3) == 0x1E ? 4 : 1;
  return n - (i - 1) >= need ? n : i - 1;  // the last character is whole, or it is left out
}

// The per-user folders named by their variable, so that a log sent for help does not carry a name: the longer (APPDATA, inside the profile) first.
void nameThePersonalFolders(std::string& message) {
  struct Folder {
    const char* variable;
    const char* name;
  };
  static const Folder folders[] = {{"APPDATA", "%APPDATA%"}, {"LOCALAPPDATA", "%LOCALAPPDATA%"}, {"USERPROFILE", "%USERPROFILE%"},
#if !defined(_WIN32)
                                   {"HOME", "~"},
#endif
  };
  for (const Folder& f : folders) {
    const char* value = std::getenv(f.variable);
    if (!value || std::strlen(value) < 4) continue;
    const std::string folder(value);
    for (size_t at = 0; (at = message.find(folder, at)) != std::string::npos;) {
      message.replace(at, folder.size(), f.name);
      at += std::strlen(f.name);
    }
  }
}

// The person's own folder of the system, whatever HOME says (a host in a sandbox has a HOME inside a container, and the paths the system gives
// back still hold `/Users/<name>`): `/Users/<name>` becomes `~`. A bare `/Users/` stays.
void maskUsersFolders(std::string& message) {
#if !defined(_WIN32)
  static const std::string prefix = "/Users/";
  for (size_t at = 0; (at = message.find(prefix, at)) != std::string::npos;) {
    size_t end = at + prefix.size();
    while (end < message.size() && message[end] != '/' && message[end] != ' ' && message[end] != '"' && message[end] != '\'' && message[end] != ',' && message[end] != ')') ++end;
    if (end == at + prefix.size()) {
      at = end;
      continue;
    }
    message.replace(at, end - at, "~");
    ++at;
  }
#else
  (void)message;
#endif
}

// What a line of the format is: one line, whole UTF-8, no personal folder.
std::string formatted(const char* format, va_list args) {
  char message[kLongestLine];
  const int n = format ? std::vsnprintf(message, sizeof message, format, args) : -1;
  if (n < 0) return std::string();
  size_t length = std::min<size_t>(static_cast<size_t>(n), sizeof message - 1);
  if (static_cast<size_t>(n) >= sizeof message) length = utf8Boundary(message, length);  // vsnprintf cut it where it liked
  std::string text(message, length);
  for (char& c : text)
    if (c == '\n' || c == '\r' || c == '\t') c = ' ';
  nameThePersonalFolders(text);
  maskUsersFolders(text);
  return text;
}

fs::path currentFile() {
  if (!named().empty()) return named();
#if defined(_WIN32)
  const fs::path folder = userDataFolder();
  return folder.empty() ? fs::path() : folder / "Logs" / "ui.log";
#else
  // `$OTOMANCER_LOG_DIR` (an absolute folder: the tests', and the helper process's, which is given the same environment) names the folder.
  if (const char* dir = std::getenv("OTOMANCER_LOG_DIR"); dir && dir[0] == '/') return fs::path(dir) / "ui.log";
#if defined(__APPLE__)
  // Where macOS programs write their logs and Console.app shows them (and no folder that asks the player a question for the host).
  const char* home = std::getenv("HOME");
  if (home && home[0] == '/') return fs::path(home) / "Library" / "Logs" / "Otomancer" / "ui.log";
#endif
  return {};
#endif
}

}  // namespace

fs::path uiLogFile() {
  try {
    std::lock_guard<std::mutex> guard(lock());
    return currentFile();
  } catch (...) {
    return {};
  }
}

void uiLogUseFile(const fs::path& file) {
  try {
    std::lock_guard<std::mutex> guard(lock());
    named() = file;
    limited().clear();
  } catch (...) {
  }
}

namespace {

// The file is full: it becomes the older file (the one before it is dropped), and a new one starts. Two processes write this file (the Plugin's
// and, on macOS, its helper's), so the rotation is made under a lock on a file beside the log (POSIX; Windows has one process that writes it),
// and the size is measured again under it: a process that measured before the other one rotated finds a fresh small file and leaves it alone,
// where it would have renamed the fresh file over the older one and lost the history in it.
void rotateIfFull(const fs::path& file) {
  std::error_code error;
#if !defined(_WIN32)
  const fs::path lockFile = file.parent_path() / (file.stem().string() + ".lock");
  const int lockFd = ::open(lockFile.c_str(), O_CREAT | O_RDWR | O_CLOEXEC, 0600);
  if (lockFd >= 0) ::flock(lockFd, LOCK_EX);
  struct Unlock {
    int fd;
    ~Unlock() {
      if (fd >= 0) ::close(fd);  // closing releases the lock
    }
  } unlock{lockFd};
#endif
  const uintmax_t size = fs::file_size(file, error);
  if (error || size <= kUiLogMaxBytes) return;
  fs::path older = file;
  older.replace_filename(file.stem().string() + ".1" + file.extension().string());
  fs::remove(older, error);
  fs::rename(file, older, error);
  if (error) fs::remove(file, error);  // it cannot be kept: the log still must not grow without bound
}

// Under the lock. The lines other threads kept, in the order they happened, then `line`.
void writeLocked(const std::string& line) {
  const fs::path file = currentFile();
  if (file.empty()) {
    for (size_t i = 0; i < kSlots; ++i)
      if (slots()[i].state.load() == 2) slots()[i].state.store(0);  // there is nowhere to write them
    return;
  }
  std::vector<std::pair<int64_t, std::string>> kept;
  static const std::string exe = executableName();
  for (size_t i = 0; i < kSlots; ++i) {
    Slot& slot = slots()[i];
    if (slot.state.load() != 2) continue;
    kept.emplace_back(slot.ms, timestamp(slot.ms) + " pid=" + std::to_string(processId()) + " exe=" + exe + " tid=" + std::to_string(slot.thread) + " " + slot.text + "\n");
    slot.state.store(0);
  }
  std::stable_sort(kept.begin(), kept.end(), [](const auto& a, const auto& b) { return a.first < b.first; });
  std::error_code error;
  fs::create_directories(file.parent_path(), error);
  rotateIfFull(file);
  std::ofstream out(file, std::ios::binary | std::ios::app);
  if (!out) return;
  for (const auto& k : kept) out << k.second;
  out << line;
}

void write(const std::string& message) {
  static const std::string exe = executableName();
  const std::string line = timestamp() + " pid=" + std::to_string(processId()) + " exe=" + exe + " tid=" + std::to_string(threadId()) + " " + message + "\n";
  std::lock_guard<std::mutex> guard(lock());
  writeLocked(line);
}

}  // namespace

void uiLog(const char* format, ...) noexcept {
  try {
    va_list args;
    va_start(args, format);
    const std::string message = formatted(format, args);
    va_end(args);
    if (format) write(message);
  } catch (...) {  // the log is never a reason for the Plugin to fail
  }
}

void uiLogText(const char* part, const std::string& text) noexcept { uiLog("%s %s", part ? part : "?", text.c_str()); }

std::string uiHelperErrorFile() {
  try {
    const fs::path log = uiLogFile();
    if (log.empty()) return {};
    std::error_code ec;
    fs::create_directories(log.parent_path(), ec);
    const fs::path file = log.parent_path() / "ui-helper.err";
    const uintmax_t size = fs::file_size(file, ec);
    if (!ec && size > kUiErrorMaxBytes) fs::resize_file(file, 0, ec);
    std::ofstream out(file, std::ios::binary | std::ios::app);  // writable, or not offered
    return out ? file.string() : std::string();
  } catch (...) {
    return {};
  }
}

void uiLogLimited(const char* key, const char* format, ...) noexcept {
  try {
    va_list args;
    va_start(args, format);
    std::string message = formatted(format, args);
    va_end(args);
    if (!format) return;
    unsigned suppressed = 0;
    {
      std::lock_guard<std::mutex> guard(lock());
      Limited* entry = nullptr;
      for (Limited& l : limited())
        if (key && l.key == std::string(key).substr(0, 80)) entry = &l;
      if (!entry && limited().size() >= 64) return;  // keys that never end are a bug somewhere: the table is bounded, and the line is not written
      const int64_t now = nowMs();
      if (!entry) {
        limited().push_back({key ? std::string(key).substr(0, 80) : std::string(), 0, 0});
        entry = &limited().back();
      } else if (now - entry->lastMs < kLimitedEveryMs) {
        ++entry->suppressed;
        return;
      }
      suppressed = entry->suppressed;
      entry->suppressed = 0;
      entry->lastMs = now;
    }
    if (suppressed) message += " (" + std::to_string(suppressed) + " similar lines since the last one were not written)";
    write(message);
  } catch (...) {
  }
}

void uiLogFromAnyThread(const char* format, ...) noexcept {
  if (!format) return;
  char text[sizeof(Slot::text)];
  va_list args;
  va_start(args, format);
  const int n = std::vsnprintf(text, sizeof text, format, args);
  va_end(args);
  if (n < 0) return;
  size_t length = std::min<size_t>(static_cast<size_t>(n), sizeof text - 1);
  if (static_cast<size_t>(n) >= sizeof text) length = utf8Boundary(text, length);
  text[length] = 0;
  for (size_t i = 0; i < length; ++i)
    if (text[i] == '\n' || text[i] == '\r' || text[i] == '\t') text[i] = ' ';
  Slot& slot = slots()[nextSlot().fetch_add(1, std::memory_order_relaxed) % kSlots];
  int free = 0;
  if (!slot.state.compare_exchange_strong(free, 1)) return;  // still waiting to be written: dropped, never waited for
  slot.ms = nowMs();
  slot.thread = threadId();
  std::memcpy(slot.text, text, length + 1);
  slot.state.store(2, std::memory_order_release);
}

std::string uiLogShorten(std::string_view text, size_t maxBytes) {
  if (text.size() <= maxBytes) return std::string(text);
  return std::string(text.substr(0, utf8Boundary(text.data(), maxBytes))) + "...";
}

std::string uiLogOrigin(const std::string& uri) {
  size_t i = 0;
  while (i < uri.size() && ((uri[i] >= 'a' && uri[i] <= 'z') || (uri[i] >= 'A' && uri[i] <= 'Z') || (i > 0 && ((uri[i] >= '0' && uri[i] <= '9') || uri[i] == '+' || uri[i] == '-' || uri[i] == '.')))) ++i;
  if (i == 0 || i >= uri.size() || uri[i] != ':' || i > 20) return "(no scheme)";
  const std::string scheme = uri.substr(0, i + 1);
  if (uri.compare(i, 3, "://") != 0) return scheme;  // data:, mailto:, blob:, javascript: ... what follows is content, not a place
  const size_t end = uri.find_first_of("/?#", i + 3);
  const bool slash = end != std::string::npos && uri[end] == '/';
  return uiLogShorten(uri.substr(0, end == std::string::npos ? uri.size() : end), 76) + (slash ? "/" : "");
}

#if defined(_WIN32)
namespace {
// The first line of a module's life: written when the host loads the DLL (the .clap, or the .vst3 that clap-wrapper makes), before any entry
// point is called, so a host that loads the module and goes no further still leaves a trace. It only opens a file and writes one line.
struct ModuleLoaded {
  ModuleLoaded() {
    HMODULE self = nullptr;
    wchar_t path[1024] = {};
    if (GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, reinterpret_cast<LPCWSTR>(&uiLogFile), &self))
      GetModuleFileNameW(self, path, 1024);
    if (!self || self == GetModuleHandleW(nullptr)) return;  // linked into an executable (the tests), not loaded by a host: nothing to say
    char narrow[2100] = {};
    WideCharToMultiByte(CP_UTF8, 0, path, -1, narrow, sizeof narrow - 1, nullptr, nullptr);
    uiLog("module loaded: %s version=%s", narrow, OTOMANCER_VERSION);
  }
} g_moduleLoaded;
}  // namespace
#endif

}  // namespace otomancer
