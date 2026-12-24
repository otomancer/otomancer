#include "window_size.h"

#include <algorithm>

#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "choc/text/choc_JSON.h"
#include "library_folder.h"

namespace otomancer {

WindowSize atLeastMinimum(WindowSize size) {
  return {std::max(size.width, kMinimumWindowSize.width), std::max(size.height, kMinimumWindowSize.height)};
}

namespace {
constexpr double kLargest = 32767;  // no window is larger (X's limit; the smallest of the platforms')
int processId() {
#if defined(_WIN32)
  return _getpid();
#else
  return static_cast<int>(getpid());
#endif
}

// window.json in the per-user folder; empty where there is no home.
std::filesystem::path sizeFile() {
  const std::filesystem::path folder = userDataFolder();
  return folder.empty() ? folder : folder / "window.json";
}
}  // namespace

WindowSize loadWindowSize() {
  try {
    std::ifstream in(sizeFile());
    if (!in) return kDefaultWindowSize;
    std::ostringstream text;
    text << in.rdbuf();
    const auto v = choc::json::parse(text.str());
    // Read as doubles: a huge number in the file must be refused before it is converted.
    const double w = v["width"].getWithDefault<double>(0), h = v["height"].getWithDefault<double>(0);
    if (!(w >= 1 && h >= 1 && w <= kLargest && h <= kLargest)) return kDefaultWindowSize;
    return atLeastMinimum({static_cast<uint32_t>(w), static_cast<uint32_t>(h)});
  } catch (const std::exception&) {
    return kDefaultWindowSize;
  }
}

void saveWindowSize(WindowSize size) {
  const std::filesystem::path file = sizeFile();
  if (file.empty()) return;
  size = atLeastMinimum(size);
  std::error_code error;
  std::filesystem::create_directories(file.parent_path(), error);
  error.clear();
  // Written aside and renamed, so that another instance never reads half a file.
  std::filesystem::path aside = file;
  aside += "." + std::to_string(processId());
  {
    std::ofstream out(aside);
    out << "{\"width\": " << size.width << ", \"height\": " << size.height << "}\n";
    if (!out.flush()) error = std::make_error_code(std::errc::io_error);
  }
  if (!error) std::filesystem::rename(aside, file, error);
  if (error) std::filesystem::remove(aside, error);
}

}  // namespace otomancer
