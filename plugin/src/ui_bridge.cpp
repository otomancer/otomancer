#include "ui_bridge.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <limits>

#include "choc/text/choc_JSON.h"

namespace otomancer {

namespace {
using choc::value::Value;
using choc::value::ValueView;

constexpr double kNone = std::numeric_limits<double>::quiet_NaN();

bool number(const ValueView& v, double& out) {
  if (v.isInt()) out = static_cast<double>(v.getInt64());
  else if (v.isFloat()) out = v.getFloat64();
  else return false;
  return std::isfinite(out);
}
bool member(const ValueView& obj, const char* name, double& out) { return obj.hasObjectMember(name) && number(obj[name], out); }
bool integer(const ValueView& obj, const char* name, int lo, int hi, int& out) {
  double d;
  if (!member(obj, name, d) || d != std::floor(d) || d < lo || d > hi) return false;
  out = static_cast<int>(d);
  return true;
}

bool decodeBase64(std::string_view text, std::vector<uint8_t>& out) {
  auto digit = [](char c) -> int {
    if (c >= 'A' && c <= 'Z') return c - 'A';
    if (c >= 'a' && c <= 'z') return c - 'a' + 26;
    if (c >= '0' && c <= '9') return c - '0' + 52;
    return c == '+' ? 62 : c == '/' ? 63 : -1;
  };
  if (text.size() % 4 != 0) return false;
  out.clear();
  out.reserve(text.size() / 4 * 3);
  for (size_t i = 0; i < text.size(); i += 4) {
    int d[4];
    int pad = 0;
    for (int k = 0; k < 4; ++k) {
      const char c = text[i + k];
      if (c == '=' && i + 4 == text.size() && k >= 2) {
        d[k] = 0;
        ++pad;
      } else if ((d[k] = digit(c)) < 0 || pad > 0) {
        return false;
      }
    }
    const uint32_t v = static_cast<uint32_t>(d[0]) << 18 | static_cast<uint32_t>(d[1]) << 12 | static_cast<uint32_t>(d[2]) << 6 | static_cast<uint32_t>(d[3]);
    out.push_back(static_cast<uint8_t>(v >> 16));
    if (pad < 2) out.push_back(static_cast<uint8_t>(v >> 8));
    if (pad < 1) out.push_back(static_cast<uint8_t>(v));
  }
  return true;
}

std::string line(Value& v) { return choc::json::toString(v); }
Value object(const char* type) {
  Value v = choc::value::createObject("");
  v.addMember("t", type);
  return v;
}
}  // namespace

UiBridge::UiBridge(Instrument& instrument, Hooks hooks) : instrument_(instrument), hooks_(std::move(hooks)) {
  for (int i = 0; i < 5; ++i) seenParam_[i] = uiParam_[i] = kNone;
}

bool UiBridge::push(const Command& c) {
  const uint32_t head = head_.load(std::memory_order_relaxed);
  if (head - tail_.load(std::memory_order_acquire) >= kQueueSize) return false;  // the audio thread is not draining: drop, never wait
  queue_[head & (kQueueSize - 1)] = c;
  head_.store(head + 1, std::memory_order_release);
  return true;
}

void UiBridge::release() {
  for (int n = 0; n < 128; ++n)
    if (held_[n] && push({Command::NoteOff, n, 0.0})) held_[n] = false;
  if (latched_ && push({Command::Latch, 0, 0.0})) latched_ = false;
  if (moving_ && push({Command::GestureEnd, 0, 0.0})) moving_ = false;
}

void UiBridge::closed() {
  release();
  helloSeen_ = false;
  outbox_.clear();
  if (hooks_.requestFlush) hooks_.requestFlush();
}

void UiBridge::drain(ParamMoved moved, Released released, void* context) {
  uint32_t tail = tail_.load(std::memory_order_relaxed);
  const uint32_t head = head_.load(std::memory_order_acquire);
  for (; tail != head; ++tail) {
    const Command& c = queue_[tail & (kQueueSize - 1)];
    switch (c.kind) {
      case Command::NoteOn: instrument_.noteOn(c.a, static_cast<int>(c.value)); break;
      case Command::NoteOff: instrument_.noteOff(c.a); break;
      case Command::AllNotesOff: instrument_.allNotesOff(); break;
      case Command::PitchBend: instrument_.pitchBend(c.value); break;
      case Command::ModWheel: instrument_.modWheel(c.value); break;
      case Command::Transport: instrument_.transport(c.a != 0); break;
      case Command::Latch: instrument_.setLatch(c.a != 0); break;
      case Command::Param:
        instrument_.setParam(static_cast<uint32_t>(c.a), c.value);
        if (moved) moved(context, static_cast<uint32_t>(c.a), c.value);
        break;
      case Command::GestureEnd:
        if (released) released(context);
        break;
    }
  }
  tail_.store(tail, std::memory_order_release);
}

void UiBridge::fromUi(std::string_view text) {
  try {
    const Value v = choc::json::parse(text);
    if (!v.isObject() || !v.hasObjectMember("t") || !v["t"].isString()) return;
    const std::string_view type = v["t"].getString();
    double d;
    int n;
    if (type == "hello") {
      release();  // a new page holds nothing: whatever the last one held is let go
      helloSeen_ = true;
      seenRevision_ = instrument_.revision();
      for (int i = 0; i < 5; ++i) {
        seenParam_[i] = instrument_.param(static_cast<uint32_t>(i));
        uiParam_[i] = kNone;
      }
      seenStatus_ = Status();
      Value state = object("state");
      const std::string json = instrument_.patchJson(0);
      state.addMember("json", json.empty() ? Value() : Value(json));
      Value macros = choc::value::createEmptyArray();
      for (int i = 0; i < 4; ++i) macros.addArrayElement(seenParam_[i]);
      state.addMember("macros", macros);
      state.addMember("morphPosition", seenParam_[4]);
      outbox_.push_back(line(state));
    } else if (type == "noteOn") {
      int velocity;
      if (integer(v, "note", 0, 127, n) && integer(v, "velocity", 1, 127, velocity) && push({Command::NoteOn, n, static_cast<double>(velocity)})) held_[n] = true;
    } else if (type == "noteOff") {
      if (integer(v, "note", 0, 127, n) && push({Command::NoteOff, n, 0.0})) held_[n] = false;
    } else if (type == "allNotesOff") {
      if (push({Command::AllNotesOff, 0, 0.0}))
        for (bool& held : held_) held = false;
    } else if (type == "pitchBend") {
      if (member(v, "value", d)) push({Command::PitchBend, 0, d});
    } else if (type == "modWheel") {
      if (member(v, "value", d)) push({Command::ModWheel, 0, d});
    } else if (type == "transport" || type == "latch") {
      const char* key = type == "transport" ? "play" : "on";
      if (v.hasObjectMember(key) && v[key].isBool() && push({type == "transport" ? Command::Transport : Command::Latch, v[key].getBool() ? 1 : 0, 0.0}) && type == "latch")
        latched_ = v[key].getBool();
    } else if (type == "macro" || type == "morphPosition") {
      int id = kParamMorphPosition;
      if (type == "macro" && !integer(v, "index", 0, 3, id)) return;
      if (!member(v, "value", d)) return;
      const double value = std::clamp(d, 0.0, 1.0);
      // The audio side is the only writer of a parameter (instrument.h): queue the move, and remember it as the window's own.
      if (!push({Command::Param, id, value})) return;
      uiParam_[id] = value;
      pushedAt_[id] = head_.load(std::memory_order_relaxed);
      moving_ = true;
      if (hooks_.requestFlush) hooks_.requestFlush();
    } else if (type == "gestureEnd") {
      if (push({Command::GestureEnd, 0, 0.0})) moving_ = false;
      if (hooks_.requestFlush) hooks_.requestFlush();
    } else if (type == "morphEngage" || type == "morphLeave") {
      if (instrument_.setMorphEngaged(type == "morphEngage") && hooks_.markDirty) hooks_.markDirty();
    } else if (type == "loadPatch") {
      int slot;
      if (!integer(v, "slot", 0, 1, slot) || !v.hasObjectMember("blob") || !v["blob"].isString()) return;
      std::vector<uint8_t> blob;
      if (!decodeBase64(v["blob"].getString(), blob)) return;
      const std::string json = v.hasObjectMember("json") && v["json"].isString() ? std::string(v["json"].getString()) : std::string();
      std::string names[4];
      const char* raw[4] = {nullptr, nullptr, nullptr, nullptr};
      if (v.hasObjectMember("macroNames") && v["macroNames"].isArray())
        for (uint32_t i = 0; i < 4 && i < v["macroNames"].size(); ++i)
          if (v["macroNames"][i].isString()) raw[i] = (names[i] = std::string(v["macroNames"][i].getString())).c_str();
      const uint32_t before = instrument_.revision();
      if (!instrument_.setPatch(slot, blob.data(), blob.size(), json, raw)) return;
      // The window made this change itself. A Patch B from it must not hide a Patch A the Plugin host loaded since the last poll.
      if (slot == 0 || before == seenRevision_) seenRevision_ = instrument_.revision();
      if (slot == 0)  // the Plugin host's Macro positions stand (docs/plugin-parameters.md): tell the window, whatever the Patch stores
        for (int i = 0; i < 4; ++i) seenParam_[i] = uiParam_[i] = kNone;
      if (hooks_.markDirty) hooks_.markDirty();
      if (slot == 0 && hooks_.macroNames) hooks_.macroNames(names);
    }
  } catch (const std::exception&) {
    // not JSON, or not the shape asked for: ignored
  }
}

std::vector<std::string> UiBridge::poll() {
  std::vector<std::string> out = std::move(outbox_);
  outbox_.clear();
  if (!helloSeen_) return out;

  // A Patch the window did not send itself: the Plugin host's browser, project or preset.
  const uint32_t revision = instrument_.revision();
  if (revision != seenRevision_) {
    seenRevision_ = revision;
    const std::string json = instrument_.patchJson(0);
    Value m = object("patch");
    m.addMember("json", json.empty() ? Value() : Value(json));
    Value macros = choc::value::createEmptyArray();
    for (int i = 0; i < 4; ++i) macros.addArrayElement(instrument_.param(static_cast<uint32_t>(i)));
    m.addMember("macros", macros);
    out.push_back(line(m));
  }
  const uint32_t tail = tail_.load(std::memory_order_acquire);
  for (int i = 0; i < 5; ++i) {
    if (static_cast<int32_t>(tail - pushedAt_[i]) < 0) continue;  // the window's own move has not arrived yet
    const double value = instrument_.param(static_cast<uint32_t>(i));
    if (value == seenParam_[i]) continue;
    seenParam_[i] = value;
    const bool own = value == uiParam_[i];
    uiParam_[i] = kNone;
    if (own) continue;
    Value m = object(i < 4 ? "macro" : "morphPosition");
    if (i < 4) m.addMember("index", i);
    m.addMember("value", value);
    out.push_back(line(m));
  }
  const Instrument::Status s = instrument_.status();
  const double peak = std::round(static_cast<double>(s.peak) * 1000.0) / 1000.0;
  if (s.voices != seenStatus_.voices || peak != seenStatus_.peak || s.running != seenStatus_.running || s.playing != seenStatus_.playing || s.step != seenStatus_.step) {
    seenStatus_ = {s.voices, peak, s.running, s.playing, s.step};
    Value m = object("status");
    m.addMember("activeVoices", s.voices);
    m.addMember("peak", peak);
    Value pattern = choc::value::createObject("");
    pattern.addMember("running", s.running);
    pattern.addMember("playing", s.playing);
    pattern.addMember("step", s.step);
    m.addMember("pattern", pattern);
    out.push_back(line(m));
  }
  return out;
}

}  // namespace otomancer
