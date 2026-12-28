#include "panel_protocol.h"

#include <algorithm>

namespace otomancer::panel {

namespace {
constexpr long kMaxSide = 16384;
constexpr long kMaxCoordinate = 1000000;

// A whole number of at most eight characters, as the next word of `line`.
std::optional<long> nextNumber(std::string_view& line) {
  const size_t end = line.find(' ');
  const std::string_view word = line.substr(0, end);
  if (word.empty() || word.size() > 8) return std::nullopt;
  size_t at = 0;
  bool negative = false;
  if (word[0] == '-') {
    negative = true;
    at = 1;
  }
  if (at == word.size()) return std::nullopt;
  long value = 0;
  for (; at < word.size(); ++at) {
    if (word[at] < '0' || word[at] > '9') return std::nullopt;
    value = value * 10 + (word[at] - '0');
  }
  line = end == std::string_view::npos ? std::string_view() : line.substr(end + 1);
  return negative ? -value : value;
}
}  // namespace

std::string formatFrame(const Frame& f) {
  return "frame " + std::to_string(f.x) + " " + std::to_string(f.y) + " " + std::to_string(f.width) + " " + std::to_string(f.height) + " " +
         std::to_string(f.window) + " " + std::to_string(f.level) + "\n";
}

std::optional<Frame> parseFrame(std::string_view line) {
  while (!line.empty() && (line.back() == '\n' || line.back() == '\r' || line.back() == ' ')) line.remove_suffix(1);
  if (line.substr(0, 6) != "frame ") return std::nullopt;
  line.remove_prefix(6);
  long v[6];
  for (int i = 0; i < 6; ++i) {
    if (line.empty() && i > 0) return std::nullopt;
    const auto n = nextNumber(line);
    if (!n) return std::nullopt;
    v[i] = *n;
  }
  if (!line.empty()) return std::nullopt;  // a seventh word
  if (v[2] < 1 || v[3] < 1 || v[2] > kMaxSide || v[3] > kMaxSide) return std::nullopt;
  for (int i : {0, 1})
    if (v[i] < -kMaxCoordinate || v[i] > kMaxCoordinate) return std::nullopt;
  return Frame{static_cast<int>(v[0]), static_cast<int>(v[1]), static_cast<int>(v[2]), static_cast<int>(v[3]), static_cast<int>(v[4]),
               static_cast<int>(v[5])};
}

const char* hiddenBecause(const HostWindowState& s) {
  if (!s.windowVisible) return "the host window is not on the screen";
  if (s.miniaturized) return "the host window is minimised";
  if (s.viewHidden) return "the Plugin's view is hidden";
  if (!s.onActiveSpace) return "the host window is on another Space";
  if (s.sheetOpen) return "a sheet of the host window is open";
  if (s.modalOpen) return "a modal window of the host is open";
  return "";
}

bool panelNeedsReorder(const std::vector<int>& frontToBack, int hostWindow, int panelWindow) {
  const auto host = std::find(frontToBack.begin(), frontToBack.end(), hostWindow);
  if (host == frontToBack.end()) return false;
  const auto panel = std::find(frontToBack.begin(), frontToBack.end(), panelWindow);
  return panel == frontToBack.end() || panel > host;
}

bool isCoveredBy(const Rect& rect, const std::vector<Rect>& above) {
  if (rect.width <= 0 || rect.height <= 0) return false;
  constexpr int kGrid = 16;
  for (int i = 0; i < kGrid; ++i) {
    for (int j = 0; j < kGrid; ++j) {
      const double px = rect.x + rect.width * (i + 0.5) / kGrid, py = rect.y + rect.height * (j + 0.5) / kGrid;
      bool inside = false;
      for (const Rect& r : above)
        if (px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height) {
          inside = true;
          break;
        }
      if (!inside) return false;
    }
  }
  return true;
}

bool hostIsOnScreen(const std::vector<int>& frontToBack, int hostWindow) {
  return hostWindow != 0 && std::find(frontToBack.begin(), frontToBack.end(), hostWindow) != frontToBack.end();
}

bool panelIsStranded(const std::vector<int>& frontToBack, int hostWindow, int panelWindow, bool panelOnActiveSpace) {
  if (!hostIsOnScreen(frontToBack, hostWindow)) return false;
  return !panelOnActiveSpace || std::find(frontToBack.begin(), frontToBack.end(), panelWindow) == frontToBack.end();
}

std::vector<Rect> coveringRects(const std::vector<ScreenWindow>& frontToBack, int panelWindow, int ownPid, int hostPid) {
  std::vector<Rect> above;
  const auto panel = std::find_if(frontToBack.begin(), frontToBack.end(), [&](const ScreenWindow& w) { return w.number == panelWindow; });
  if (panel == frontToBack.end()) return above;
  for (auto w = frontToBack.begin(); w != panel; ++w)
    if (w->pid != ownPid && w->pid != hostPid && w->alpha > 0.05 && w->layer < 20) above.push_back(w->bounds);
  return above;
}

bool shouldTryRecovery(long occludedMs, long sinceLastMs, int attempts) {
  if (occludedMs < 600) return false;  // an occlusion that comes and goes with the host's own reordering is not stuck
  return attempts < 3 && sinceLastMs >= 1000;
}

bool recoveryCountResets(long visibleMs) { return visibleMs >= 5000; }

int recoveryStagesAllowed(bool panelListedButOffTheActiveSpace) { return panelListedButOffTheActiveSpace ? 1 : 3; }

bool hostAbsentTooLong(long ms) { return ms >= 3000; }

std::string recoveryBlockedBy(bool panelIsKey, bool textFieldWantsKeys, bool fileDialogOpen, bool displayAsleep, bool screenLockedOrSaver) {
  if (panelIsKey || textFieldWantsKeys) return "the panel has the keys or a text field wants them";
  if (fileDialogOpen) return "a file dialog is open";
  if (displayAsleep) return "the display is asleep";
  if (screenLockedOrSaver) return "the screen is locked or the screen saver is running";
  return "";
}

bool shouldRetryActivation(int front, int helper, int previous) { return previous > 0 && front != helper && front == previous; }

int activationHandback(int front, int helper, int previous, int host) {
  if (front != helper) return 0;
  if (previous > 0 && previous != helper) return previous;
  return host > 0 ? host : 0;
}

}  // namespace otomancer::panel
