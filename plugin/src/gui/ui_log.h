// The window's own log, written by the Plugin and by its helper process (docs/plugin-window.md, macOS): a Plugin host gives no place to
// look at when a window misbehaves, so what the window did (the helper started, the panel shown or hidden and why, a webview that did not
// come up) goes to one small file the owner can send back. Never what the page said, never a key. Bounded: 256 KiB, one older file.
// `$OTOMANCER_LOG_DIR`, or `~/Library/Logs/Otomancer` (where macOS programs write logs and Console.app shows them), file `ui.log`.
#pragma once
#include <sys/time.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <filesystem>
#include <mutex>
#include <string>
#include <system_error>

namespace otomancer {

inline constexpr size_t kUiLogLimit = 256u << 10;
inline constexpr size_t kUiLogLine = 600;
inline constexpr size_t kUiErrorLimit = 64u << 10;

inline std::filesystem::path uiLogFolder() {
  if (const char* dir = std::getenv("OTOMANCER_LOG_DIR"); dir && dir[0] == '/') return dir;
  const char* home = std::getenv("HOME");
  return home && home[0] == '/' ? std::filesystem::path(home) / "Library" / "Logs" / "Otomancer" : std::filesystem::path();
}

// One line: the time, the process, `part` ("plugin" or "helper") and `text`. Failures are ignored: a log is never a reason for the window to fail.
inline void uiLog(const char* part, std::string text) {
  static std::mutex lock;
  std::lock_guard<std::mutex> guard(lock);
  const std::filesystem::path folder = uiLogFolder();
  if (folder.empty()) return;
  for (char& c : text)
    if (static_cast<unsigned char>(c) < 0x20) c = ' ';
  if (text.size() > kUiLogLine) text.resize(kUiLogLine);
  std::error_code ec;
  std::filesystem::create_directories(folder, ec);
  const std::filesystem::path file = folder / "ui.log";
  const auto size = std::filesystem::file_size(file, ec);
  if (!ec && size > kUiLogLimit) std::filesystem::rename(file, folder / "ui.log.1", ec);
  if (FILE* f = std::fopen(file.c_str(), "ab")) {
    timeval tv;
    gettimeofday(&tv, nullptr);
    tm local;
    localtime_r(&tv.tv_sec, &local);
    std::fprintf(f, "%02d:%02d:%02d.%03d pid %d %s %s\n", local.tm_hour, local.tm_min, local.tm_sec, static_cast<int>(tv.tv_usec / 1000),
                 static_cast<int>(getpid()), part, text.c_str());
    std::fclose(f);
  }
}

// Where the helper's standard error goes (a crash report, a dyld message): `ui-helper.err` beside the log, emptied when it passes 64 KiB. Empty
// when that folder cannot be written to: the helper then starts anyway, with its standard error going nowhere.
inline std::string uiHelperErrorFile() {
  const std::filesystem::path folder = uiLogFolder();
  if (folder.empty()) return {};
  std::error_code ec;
  std::filesystem::create_directories(folder, ec);
  const std::filesystem::path file = folder / "ui-helper.err";
  const auto size = std::filesystem::file_size(file, ec);
  if (!ec && size > kUiErrorLimit) std::filesystem::resize_file(file, 0, ec);
  FILE* f = std::fopen(file.c_str(), "ab");  // writable, or not offered
  if (!f) return {};
  std::fclose(f);
  return file.string();
}

}  // namespace otomancer
