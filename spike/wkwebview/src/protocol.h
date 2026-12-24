// Pure logic shared by the plugin and the helper, with a test that runs on any OS: the lines the plugin writes to the helper process's
// stdin (process model "helper"), and where the log file is.
#pragma once
#include <optional>
#include <string>
#include <string_view>

namespace wkspike {

// "frame": where the host's view is on the screen (Cocoa screen points, origin bottom-left), the host window's number and level.
// macOS cannot put one process's view inside another's, so the helper keeps a borderless window of its own over the host's view.
struct Command {
  enum Kind { Frame, Show, Hide, Quit } kind;
  int x = 0, y = 0, width = 0, height = 0;
  int window = 0, level = 0;
};

inline constexpr int kMaxSide = 16384;
inline constexpr int kMaxCoordinate = 1000000;
inline constexpr size_t kMaxLogText = 400;

inline std::optional<Command> parseCommand(std::string_view line) {
  while (!line.empty() && (line.back() == '\n' || line.back() == '\r' || line.back() == ' ')) line.remove_suffix(1);
  if (line == "show") return Command{Command::Show};
  if (line == "hide") return Command{Command::Hide};
  if (line == "quit") return Command{Command::Quit};
  if (line.substr(0, 6) != "frame ") return std::nullopt;
  line.remove_prefix(6);
  long values[6];
  for (int i = 0; i < 6; ++i) {
    const size_t end = line.find(' ');
    const std::string_view word = line.substr(0, end);
    if (word.empty() || word.size() > 8) return std::nullopt;
    size_t at = 0;
    bool negative = false;
    if (word[0] == '-') { negative = true; at = 1; }
    if (at == word.size()) return std::nullopt;
    long v = 0;
    for (; at < word.size(); ++at) {
      if (word[at] < '0' || word[at] > '9') return std::nullopt;
      v = v * 10 + (word[at] - '0');
    }
    values[i] = negative ? -v : v;
    if (i < 5) {
      if (end == std::string_view::npos) return std::nullopt;
      line.remove_prefix(end + 1);
    } else if (end != std::string_view::npos) {
      return std::nullopt;  // a seventh word
    }
  }
  const long w = values[2], h = values[3];
  if (w < 1 || h < 1 || w > kMaxSide || h > kMaxSide) return std::nullopt;
  for (int i : {0, 1}) if (values[i] < -kMaxCoordinate || values[i] > kMaxCoordinate) return std::nullopt;
  Command c{Command::Frame};
  c.x = static_cast<int>(values[0]);
  c.y = static_cast<int>(values[1]);
  c.width = static_cast<int>(w);
  c.height = static_cast<int>(h);
  c.window = static_cast<int>(values[4]);
  c.level = static_cast<int>(values[5]);
  return c;
}

inline std::string formatFrame(int x, int y, int w, int h, int window, int level) {
  return "frame " + std::to_string(x) + " " + std::to_string(y) + " " + std::to_string(w) + " " + std::to_string(h) + " " +
         std::to_string(window) + " " + std::to_string(level) + "\n";
}

// The one log file of the spike: every process (the host's, the helper) appends to it. ~/Library/Logs is where macOS programs write
// logs, and Console.app shows it; Desktop, Documents and Downloads would make Sequoia ask the owner a question for the DAW.
inline std::string logDirectory(std::string home) {
  while (home.size() > 1 && home.back() == '/') home.pop_back();
  return home + "/Library/Logs/Otomancer";
}
inline std::string logPath(const std::string& home) { return logDirectory(home) + "/wkspike.log"; }

// What the page sends to the log: one line, not unbounded.
inline std::string cleanLogText(std::string_view text) {
  std::string s(text.substr(0, kMaxLogText));
  for (char& c : s) if (c == '\n' || c == '\r' || static_cast<unsigned char>(c) < 0x20) c = ' ';
  return s;
}

}  // namespace wkspike
