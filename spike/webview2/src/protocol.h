// The lines the plugin writes to the helper process's stdin (process model "helper"). Portable on purpose: it has a test.
#pragma once
#include <optional>
#include <string>
#include <string_view>

namespace wv2spike {

struct Command {
  enum Kind { Size, Show, Hide, Quit } kind;
  int width = 0;
  int height = 0;
};

inline constexpr int kMaxSide = 16384;

inline std::optional<Command> parseCommand(std::string_view line) {
  while (!line.empty() && (line.back() == '\n' || line.back() == '\r' || line.back() == ' ')) line.remove_suffix(1);
  if (line == "show") return Command{Command::Show};
  if (line == "hide") return Command{Command::Hide};
  if (line == "quit") return Command{Command::Quit};
  if (line.substr(0, 5) != "size ") return std::nullopt;
  const std::string rest(line.substr(5));
  const auto space = rest.find(' ');
  if (space == std::string::npos) return std::nullopt;
  auto number = [](const std::string& s) -> int {
    if (s.empty() || s.size() > 6) return 0;
    int v = 0;
    for (char c : s) {
      if (c < '0' || c > '9') return 0;
      v = v * 10 + (c - '0');
    }
    return v;
  };
  const int w = number(rest.substr(0, space));
  const int h = number(rest.substr(space + 1));
  if (w < 1 || h < 1 || w > kMaxSide || h > kMaxSide) return std::nullopt;
  return Command{Command::Size, w, h};
}

inline std::string formatSize(int w, int h) { return "size " + std::to_string(w) + " " + std::to_string(h) + "\n"; }

}  // namespace wv2spike
