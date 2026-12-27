#include "ui_log.h"

#include <chrono>
#include <cstdarg>
#include <cstdio>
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

namespace otomancer {

namespace fs = std::filesystem;

namespace {

constexpr size_t kLongestLine = 2000;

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
#else
    return "?";
#endif
  } catch (...) {
    return "?";
  }
}

std::string timestamp() {
  using namespace std::chrono;
  const auto now = system_clock::now();
  const auto ms = duration_cast<milliseconds>(now.time_since_epoch()).count();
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

fs::path currentFile() {
  if (!named().empty()) return named();
#if defined(_WIN32)
  const fs::path folder = userDataFolder();
  return folder.empty() ? fs::path() : folder / "Logs" / "ui.log";
#else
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
  } catch (...) {
  }
}

void uiLog(const char* format, ...) noexcept {
  try {
    char message[kLongestLine];
    va_list args;
    va_start(args, format);
    const int n = format ? std::vsnprintf(message, sizeof message, format, args) : -1;
    va_end(args);
    if (n < 0) return;
    for (char* c = message; *c; ++c)
      if (*c == '\n' || *c == '\r' || *c == '\t') *c = ' ';

    static const std::string exe = executableName();
    const std::string line = timestamp() + " pid=" + std::to_string(processId()) + " exe=" + exe + " tid=" + std::to_string(threadId()) + " " + message + "\n";

    std::lock_guard<std::mutex> guard(lock());
    const fs::path file = currentFile();
    if (file.empty()) return;
    std::error_code error;
    fs::create_directories(file.parent_path(), error);
    const uintmax_t size = fs::file_size(file, error);
    const bool tooBig = !error && size > kUiLogMaxBytes;
    std::ofstream out(file, std::ios::binary | (tooBig ? std::ios::trunc : std::ios::app));
    if (!out) return;
    if (tooBig) out << timestamp() << " pid=" << processId() << " exe=" << exe << " tid=" << threadId() << " log truncated (it was " << size << " bytes)\n";
    out << line;
  } catch (...) {  // the log is never a reason for the Plugin to fail
  }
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
