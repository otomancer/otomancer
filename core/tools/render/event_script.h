// The render tool's event script: a plain-text list of note events, plus the standard loudness test signal.
//
//   # comment
//   0      on  48 100      <time in seconds> on <note 0..127> <velocity 1..127>
//   2.0    off 48          <time in seconds> off <note>
//   1.0    play            Pattern transport: Play (runs the Pattern on its stored chord); `stop` is Stop
//   @96000 off 52          a time written as @<frame> is an exact sample position
//   until 8                the signal lasts at least this long (seconds, or @<frame>) before the tail starts
//   block 128              frames per llm_process call (1..kRenderBlock); the resolved script carries it so that
//                          every host renders with the same block splitting
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <sstream>
#include <string>
#include <vector>

namespace llmsynth::render {

// The one source of the render block size: frames per llm_process call (events split blocks). The resolved script
// (`--write-script`) carries it to the WASM parity render.
inline constexpr int kRenderBlock = 128;

struct Event {
  enum Kind { On, Off, Play, Stop };
  uint64_t frame = 0;
  Kind kind = On;
  int note = 0;
  int velocity = 0;  // On only
};

struct Script {
  std::vector<Event> events;  // ordered by frame (stable)
  int blockFrames = kRenderBlock;
  uint64_t untilFrame = 0;    // the signal lasts at least until here; the tail starts at max(last event, untilFrame)
};

namespace detail {

inline bool parseTime(const std::string& token, double sampleRate, uint64_t* frame) {
  const bool exact = !token.empty() && token[0] == '@';
  const std::string num = exact ? token.substr(1) : token;
  char* end = nullptr;
  const double v = std::strtod(num.c_str(), &end);
  if (num.empty() || *end != '\0' || !std::isfinite(v) || v < 0.0) return false;
  *frame = exact ? static_cast<uint64_t>(v) : static_cast<uint64_t>(std::llround(v * sampleRate));
  return true;
}

inline bool parseInt(const std::string& token, int lo, int hi, int* out) {
  char* end = nullptr;
  const long v = std::strtol(token.c_str(), &end, 10);
  if (token.empty() || *end != '\0' || v < lo || v > hi) return false;
  *out = static_cast<int>(v);
  return true;
}

}  // namespace detail

// Parses a script. On failure returns false and sets `error` to "line N: ...".
inline bool parseEventScript(const std::string& text, double sampleRate, Script* out, std::string* error) {
  Script script;
  std::istringstream lines(text);
  std::string line;
  int lineNo = 0;
  auto fail = [&](const char* why) {
    *error = "line " + std::to_string(lineNo) + ": " + why;
    return false;
  };
  while (std::getline(lines, line)) {
    ++lineNo;
    if (const size_t hash = line.find('#'); hash != std::string::npos) line.erase(hash);
    std::istringstream words(line);
    std::vector<std::string> t;
    for (std::string w; words >> w;) t.push_back(w);
    if (t.empty()) continue;
    if (t[0] == "until") {
      if (t.size() != 2) return fail("expected: until <time>");
      if (!detail::parseTime(t[1], sampleRate, &script.untilFrame)) return fail("bad time");
      continue;
    }
    if (t[0] == "block") {
      int n = 0;
      if (t.size() != 2 || !detail::parseInt(t[1], 1, kRenderBlock, &n)) return fail("expected: block <1..kRenderBlock>");
      script.blockFrames = n;
      continue;
    }
    Event e;
    if (!detail::parseTime(t[0], sampleRate, &e.frame)) return fail("bad time (expected seconds, @frame or 'until')");
    if (t.size() < 2) return fail("expected: <time> on|off <note> ...");
    if (t[1] == "on") {
      if (t.size() != 4) return fail("expected: <time> on <note> <velocity>");
      e.kind = Event::On;
      if (!detail::parseInt(t[2], 0, 127, &e.note)) return fail("note must be 0..127");
      if (!detail::parseInt(t[3], 1, 127, &e.velocity)) return fail("velocity must be 1..127");
    } else if (t[1] == "off") {
      if (t.size() != 3) return fail("expected: <time> off <note>");
      e.kind = Event::Off;
      if (!detail::parseInt(t[2], 0, 127, &e.note)) return fail("note must be 0..127");
    } else if (t[1] == "play" || t[1] == "stop") {
      if (t.size() != 2) return fail("expected: <time> play|stop");
      e.kind = t[1] == "play" ? Event::Play : Event::Stop;
    } else {
      return fail("expected 'on', 'off', 'play' or 'stop'");
    }
    script.events.push_back(e);
  }
  std::stable_sort(script.events.begin(), script.events.end(), [](const Event& a, const Event& b) { return a.frame < b.frame; });
  *out = script;
  return true;
}

// The script as text with exact frame positions: parsing it again at the same sample rate gives the same Script.
inline std::string formatEventScript(const Script& s) {
  std::string out;
  for (const Event& e : s.events) {
    out += "@" + std::to_string(e.frame);
    if (e.kind == Event::Play || e.kind == Event::Stop) {
      out += e.kind == Event::Play ? " play\n" : " stop\n";
      continue;
    }
    out += (e.kind == Event::On ? " on " : " off ") + std::to_string(e.note);
    if (e.kind == Event::On) out += " " + std::to_string(e.velocity);
    out += "\n";
  }
  out += "block " + std::to_string(s.blockFrames) + "\n";
  out += "until @" + std::to_string(s.untilFrame) + "\n";
  return out;
}

// The loudness test signal of docs/factory-patches.md#loudness-reference (the tail to silence is added by the renderer).
//  - no Pattern: the chord C3-E3-G3 (MIDI 48, 52, 55) at velocity 100, held 2 s, then released;
//  - with a Pattern: Play at frame 0, then 4 bars of 4 beats at the Patch's tempo, no keys held (the Pattern plays its stored chord).
inline Script standardSignal(bool hasPattern, double tempoBpm, double sampleRate) {
  Script s;
  if (hasPattern) {
    s.events.push_back({0, Event::Play, 0, 0});
    s.untilFrame = static_cast<uint64_t>(std::llround(4.0 * 4.0 * 60.0 / tempoBpm * sampleRate));
    return s;
  }
  const int chord[3] = {48, 52, 55};
  const uint64_t release = static_cast<uint64_t>(std::llround(2.0 * sampleRate));
  for (const int n : chord) s.events.push_back({0, Event::On, n, 100});
  for (const int n : chord) s.events.push_back({release, Event::Off, n, 0});
  s.untilFrame = release;
  return s;
}

}  // namespace llmsynth::render
