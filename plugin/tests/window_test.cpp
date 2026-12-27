// The Plugin's window seen from the instance (docs/plugin-window.md): the lines that pass between the window and the UiBridge,
// through the Plugin's own entry points and a test host. No window is opened: the helper process has its own test.
#include <cmath>
#include <cstring>
#if defined(__linux__) || defined(__APPLE__)
#include <sys/stat.h>
#include <unistd.h>

#include <cstdlib>
#include <filesystem>
#include <fstream>
#endif
#include <string>
#include <vector>

#include "alloc_counter.h"
#include "check.h"
#include "choc/text/choc_JSON.h"
#include "factory_presets.h"
#include "patch_schema.h"
#include "test_host.h"
#include "ui_bridge.h"

namespace schema = llmsynth::schema;
using testhost::Audio;
using testhost::Event;
using testhost::Host;
using testhost::OutEvent;

namespace {

double rms(const std::vector<float>& v, size_t from, size_t to) {
  double sum = 0.0;
  for (size_t i = from; i < to; ++i) sum += static_cast<double>(v[i]) * v[i];
  return std::sqrt(sum / static_cast<double>(to - from));
}

std::string base64(const uint8_t* p, size_t n) {
  static const char* kDigits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (size_t i = 0; i < n; i += 3) {
    const uint32_t v = static_cast<uint32_t>(p[i]) << 16 | (i + 1 < n ? static_cast<uint32_t>(p[i + 1]) << 8 : 0) | (i + 2 < n ? p[i + 2] : 0);
    out += kDigits[v >> 18 & 63];
    out += kDigits[v >> 12 & 63];
    out += i + 1 < n ? kDigits[v >> 6 & 63] : '=';
    out += i + 2 < n ? kDigits[v & 63] : '=';
  }
  return out;
}

// A loadPatch line with the default Patch as its blob, `json` as its JSON (a string) and four Macro names.
std::string loadPatchLine(int slot, const std::string& json, const char* const names[4]) {
  schema::PatchBlob blob;
  schema::setDefaults(blob);
  choc::value::Value m = choc::value::createObject("");
  m.addMember("t", "loadPatch");
  m.addMember("slot", slot);
  m.addMember("blob", base64(reinterpret_cast<const uint8_t*>(&blob), sizeof(blob)));
  m.addMember("json", json);
  auto list = choc::value::createEmptyArray();
  for (int i = 0; i < 4; ++i) list.addArrayElement(names[i]);
  m.addMember("macroNames", list);
  return choc::json::toString(m);
}

std::vector<uint8_t> unbase64(const std::string& text) {
  std::vector<uint8_t> out;
  uint32_t acc = 0;
  int bits = 0;
  for (char c : text) {
    const char* digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const char* at = c == '=' ? nullptr : std::strchr(digits, c);
    if (!at) continue;
    acc = acc << 6 | static_cast<uint32_t>(at - digits);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<uint8_t>(acc >> bits));
    }
  }
  return out;
}

// A loadPatch line for `slot` with `blob` and `json`.
std::string loadBlobLine(int slot, const schema::PatchBlob& blob, const std::string& json) {
  choc::value::Value m = choc::value::createObject("");
  m.addMember("t", "loadPatch");
  m.addMember("slot", slot);
  m.addMember("blob", base64(reinterpret_cast<const uint8_t*>(&blob), sizeof(blob)));
  m.addMember("json", json);
  return choc::json::toString(m);
}

choc::value::Value parse(const std::string& line) { return choc::json::parse(line); }
bool is(const std::string& line, const char* type) {
  const auto v = parse(line);
  return v.isObject() && v.hasObjectMember("t") && std::string(v["t"].getString()) == type;
}
// The lines of one type among `lines`.
std::vector<choc::value::Value> ofType(const std::vector<std::string>& lines, const char* type) {
  std::vector<choc::value::Value> found;
  for (const auto& l : lines)
    if (is(l, type)) found.push_back(parse(l));
  return found;
}
// Drops the status lines: they come with every poll while a note sounds.
std::vector<std::string> withoutStatus(std::vector<std::string> lines) {
  std::vector<std::string> kept;
  for (auto& l : lines)
    if (!is(l, "status")) kept.push_back(std::move(l));
  return kept;
}

std::string noteOn(int note, int velocity) { return "{\"t\":\"noteOn\",\"note\":" + std::to_string(note) + ",\"velocity\":" + std::to_string(velocity) + "}"; }
std::string macroLine(int index, double value) { return "{\"t\":\"macro\",\"index\":" + std::to_string(index) + ",\"value\":" + std::to_string(value) + "}"; }

}  // namespace

static void testHelloAnswersWithTheStateOfAFreshInstance() {
  Host h;
  const auto out = h.uiBridge()->poll();  // nothing yet: the window has not asked
  CHECK(ofType(out, "state").empty());
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  const auto lines = h.uiBridge()->poll();
  const auto states = ofType(lines, "state");
  CHECK(states.size() == 1);
  if (states.size() != 1) return;
  const auto& s = states[0];
  CHECK(s["json"].isVoid());  // no Patch of its own: the default Patch plays
  CHECK(s["macros"].size() == 4 && s["macros"][0].getWithDefault<double>(-1) == 0.0);
  CHECK(s["morphPosition"].getWithDefault<double>(-1) == 0.0);
}

static void testHelloTellsTheMorphTheInstanceHolds() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  auto states = ofType(h.uiBridge()->poll(), "state");
  CHECK(states.size() == 1 && states[0]["morph"]["engaged"].getWithDefault<bool>(true) == false && states[0]["morph"]["json"].isVoid());
  schema::PatchBlob b;
  schema::setDefaults(b);
  h.uiBridge()->fromUi(loadBlobLine(1, b, "{\"name\":\"B side\"}"));
  CHECK(h.instrument()->setMorphEngaged(true));
  h.instrument()->setParam(4, 0.35);
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  states = ofType(h.uiBridge()->poll(), "state");
  CHECK(states.size() == 1);
  if (states.size() != 1) return;
  CHECK(states[0]["morph"]["engaged"].getWithDefault<bool>(false));
  CHECK(std::string(states[0]["morph"]["json"].getString()) == "{\"name\":\"B side\"}");
  CHECK_NEAR(states[0]["morphPosition"].getWithDefault<double>(-1), 0.35, 1e-9);
}

static void testAProjectStateLoadedMeanwhileReachesTheWindowWithItsMorph() {
  Host source;
  schema::PatchBlob b;
  schema::setDefaults(b);
  source.uiBridge()->fromUi(loadBlobLine(1, b, "{\"name\":\"B side\"}"));
  CHECK(source.instrument()->setMorphEngaged(true));
  source.instrument()->setParam(4, 0.6);
  std::vector<uint8_t> state;
  CHECK(source.saveState(state));
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  CHECK(h.loadState(state));
  const auto patches = ofType(h.uiBridge()->poll(), "patch");
  CHECK(patches.size() == 1);
  if (patches.size() != 1) return;
  CHECK(patches[0]["morph"]["engaged"].getWithDefault<bool>(false));
  CHECK(std::string(patches[0]["morph"]["json"].getString()) == "{\"name\":\"B side\"}");
  CHECK_NEAR(patches[0]["morphPosition"].getWithDefault<double>(-1), 0.6, 1e-9);
}

static void testHelloAnswersWithThePatchAndMacroPositionsTheInstanceHolds() {
  Host h;
  const char* names[4] = {"Dust", "Squirrels", "Wind", "Orbit"};
  h.uiBridge()->fromUi(loadPatchLine(0, "{\"name\":\"Lunar\"}", names));
  h.instrument()->setParam(1, 0.25);
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  const auto states = ofType(h.uiBridge()->poll(), "state");
  CHECK(states.size() == 1);
  if (states.size() != 1) return;
  CHECK(std::string(states[0]["json"].getString()) == "{\"name\":\"Lunar\"}");
  CHECK_NEAR(states[0]["macros"][1].getWithDefault<double>(-1), 0.25, 1e-9);
}

static void testNotesFromTheWindowSoundAndStopThroughTheAudioThread() {
  Host h;
  h.uiBridge()->fromUi(noteOn(60, 100));
  Audio a = h.render({}, 24000, 512);
  CHECK(rms(a.left, 2000, 20000) > 0.001);
  h.uiBridge()->fromUi("{\"t\":\"noteOff\",\"note\":60}");
  h.uiBridge()->fromUi("{\"t\":\"allNotesOff\"}");
  Audio b = h.render({}, 96000, 512);
  CHECK(rms(b.left, 90000, 96000) < 1e-4);
}

static void testTheWindowMovesAMacroAndTheHostRecordsItAsOneGesture() {
  Host h;
  h.uiBridge()->fromUi(macroLine(2, 0.5));
  CHECK(h.flushRequests() > 0);  // the audio side (process, or a flush) is the only writer of a parameter
  CHECK(ofType(h.uiBridge()->poll(), "macro").empty());  // and nothing is said about it before it arrived
  h.render({}, 512, 512);
  h.uiBridge()->fromUi(macroLine(2, 0.6));
  h.render({}, 512, 512);
  // begin, one value per move, and no end while the knob is held, however long it stays still (unlike a CC): touch automation
  // would take the parameter back. The end comes with the release.
  h.render({}, 48000, 512);
  for (const OutEvent& e : h.sent()) CHECK(!(e.id == 2 && e.type == CLAP_EVENT_PARAM_GESTURE_END));
  h.uiBridge()->fromUi("{\"t\":\"gestureEnd\"}");
  h.render({}, 512, 512);
  int begins = 0, ends = 0, values = 0;
  double last = -1;
  for (const OutEvent& e : h.sent()) {
    if (e.id != 2) continue;
    if (e.type == CLAP_EVENT_PARAM_GESTURE_BEGIN) ++begins;
    if (e.type == CLAP_EVENT_PARAM_GESTURE_END) ++ends;
    if (e.type == CLAP_EVENT_PARAM_VALUE) { ++values; last = e.value; }
  }
  CHECK(begins == 1 && ends == 1 && values == 2);
  CHECK_NEAR(last, 0.6, 1e-9);
  // and the window is not told about its own move
  CHECK(ofType(h.uiBridge()->poll(), "macro").empty());
}

static void testAMacroMovedWhileTheHostIsNotProcessingIsAWholeGestureInTheFlushes() {
  Host h;
  h.uiBridge()->fromUi(macroLine(0, 0.9));
  h.flush(nullptr, 0);
  h.uiBridge()->fromUi("{\"t\":\"gestureEnd\"}");
  h.flush(nullptr, 0);
  std::vector<uint16_t> types;
  for (const OutEvent& e : h.sent()) types.push_back(e.type);
  CHECK(types.size() == 3);
  if (types.size() == 3) {
    CHECK(types[0] == CLAP_EVENT_PARAM_GESTURE_BEGIN && types[1] == CLAP_EVENT_PARAM_VALUE && types[2] == CLAP_EVENT_PARAM_GESTURE_END);
  }
}

static void testAutomationAndCCsReachTheWindowOnceAndNotAsItsOwnEcho() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  Event ev[1] = {{100, Event::Param, 1, 0, 0}};
  ev[0].value = 0.75;
  h.render({ev[0]}, 512, 512);
  auto moved = ofType(h.uiBridge()->poll(), "macro");
  CHECK(moved.size() == 1);
  if (moved.size() == 1) {
    CHECK(moved[0]["index"].getWithDefault<int>(-1) == 1);
    CHECK_NEAR(moved[0]["value"].getWithDefault<double>(-1), 0.75, 1e-9);
  }
  CHECK(ofType(h.uiBridge()->poll(), "macro").empty());  // told once
  // the Morph position
  Event mp = {10, Event::Param, 4, 0, 0};
  mp.value = 0.4;
  h.render({mp}, 512, 512);
  const auto morph = ofType(h.uiBridge()->poll(), "morphPosition");
  CHECK(morph.size() == 1);
}

static void testAPatchFromTheWindowIsKeptForTheProjectAndRenamesTheMacros() {
  Host h;
  const char* names[4] = {"Dust", "Squirrels", "Wind", "Orbit"};
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi(loadPatchLine(0, "{\"name\":\"Lunar\"}", names));
  CHECK(h.instrument()->patchJson(0) == "{\"name\":\"Lunar\"}");
  CHECK(h.instrument()->macroName(1) == "Squirrels");
  clap_param_info info;
  CHECK(h.params()->get_info(h.plugin(), 1, &info) && std::strcmp(info.name, "Squirrels") == 0);
  CHECK(ofType(h.uiBridge()->poll(), "patch").empty());  // its own change does not come back
  // and a project saved now reopens with it
  std::vector<uint8_t> state;
  CHECK(h.saveState(state));
  Host again(48000.0, 8192, true, false);
  CHECK(again.loadState(state));
  CHECK(again.instrument()->patchJson(0) == "{\"name\":\"Lunar\"}");
}

static void testAPatchLineThatIsDamagedOrIncompleteChangesNothing() {
  Host h;
  const char* names[4] = {"A", "B", "C", "D"};
  std::string bad = loadPatchLine(0, "{}", names);
  bad.replace(bad.find("\"blob\":\"") + 8, 4, "!!!!");  // not base64
  h.uiBridge()->fromUi(bad);
  h.uiBridge()->fromUi("{\"t\":\"loadPatch\",\"slot\":0,\"blob\":\"AAAA\",\"json\":\"{}\"}");  // not a Patch the core accepts
  h.uiBridge()->fromUi("{\"t\":\"loadPatch\",\"slot\":7}");
  CHECK(h.instrument()->patchJson(0).empty());
}

static void testLinesThatAreNotUnderstoodChangeNothing() {
  Host h;
  const char* junk[] = {"", "not json", "[]", "{}", "{\"t\":5}", "{\"t\":\"nope\"}", "{\"t\":\"noteOn\"}", "{\"t\":\"noteOn\",\"note\":\"x\",\"velocity\":1}",
                        "{\"t\":\"macro\",\"index\":9,\"value\":0.5}", "{\"t\":\"macro\",\"index\":0,\"value\":null}", "{\"t\":\"macro\",\"index\":0}"};
  for (const char* line : junk) h.uiBridge()->fromUi(line);
  h.render({}, 4096, 512);
  CHECK(h.instrument()->param(0) == 0.0);
  CHECK(rms(h.render({}, 4096, 512).left, 0, 4096) < 1e-6);
}

static void testAFactoryPresetFromTheHostReachesTheOpenWindow() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  size_t count = 0;
  const otomancer::FactoryPreset* presets = otomancer::factoryPresets(&count);
  CHECK(count > 1);
  CHECK(h.loadPreset(presets[1].loadKey));
  const auto lines = h.uiBridge()->poll();
  const auto patches = ofType(lines, "patch");
  CHECK(patches.size() == 1);
  if (patches.size() == 1) CHECK(std::string(patches[0]["json"].getString()) == h.instrument()->patchJson(0));
  CHECK(ofType(h.uiBridge()->poll(), "patch").empty());  // told once
}

static void testOpeningTheWindowLeavesAMorphAsItIs() {
  Host h;
  const char* names[4] = {"A", "B", "C", "D"};
  h.uiBridge()->fromUi(loadPatchLine(1, "{\"name\":\"B\"}", names));
  CHECK(h.instrument()->setMorphEngaged(true));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.render({}, 512, 512);
  CHECK(h.instrument()->engine().morphEngaged());
}

static void testAfterAPatchLoadedInTheWindowItIsToldTheMacroPositionsTheHostKeeps() {
  Host h;
  const char* names[4] = {"A", "B", "C", "D"};
  h.instrument()->setParam(1, 0.25);
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi(loadPatchLine(0, "{\"name\":\"Loaded\"}", names));
  const auto lines = h.uiBridge()->poll();
  CHECK(ofType(lines, "patch").empty());
  const auto macros = ofType(lines, "macro");
  CHECK(macros.size() == 4);
  if (macros.size() == 4) CHECK_NEAR(macros[1]["value"].getWithDefault<double>(-1), 0.25, 1e-9);
}

static void testAPatchFromTheHostCarriesItsMacroPositionsAndMayHaveNoJson() {
  Host fresh;
  std::vector<uint8_t> plain;
  CHECK(fresh.saveState(plain));  // the default Patch: no JSON
  Host h;
  h.instrument()->setParam(2, 0.5);
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  CHECK(h.loadState(plain));
  const auto patches = ofType(h.uiBridge()->poll(), "patch");
  CHECK(patches.size() == 1);
  if (patches.size() != 1) return;
  CHECK(patches[0]["json"].isVoid());
  CHECK(patches[0]["macros"].size() == 4 && patches[0]["macros"][2].getWithDefault<double>(-1) == 0.0);
}

static void testAQueuedMoveIsNeverEchoedBackWhileNewerOnesWait() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi(macroLine(0, 0.2));
  h.uiBridge()->fromUi(macroLine(0, 0.8));
  h.render({}, 512, 512);
  CHECK_NEAR(h.instrument()->param(0), 0.8, 1e-9);
  CHECK(ofType(h.uiBridge()->poll(), "macro").empty());
}

static void testReleasingTheKnobEndsTheGestureAtOnce() {
  Host h;
  h.uiBridge()->fromUi(macroLine(1, 0.4));
  h.uiBridge()->fromUi("{\"t\":\"gestureEnd\"}");
  h.render({}, 512, 512);  // far less than the 300 ms a CC needs
  int ends = 0;
  for (const OutEvent& e : h.sent()) ends += e.type == CLAP_EVENT_PARAM_GESTURE_END && e.id == 1;
  CHECK(ends == 1);
}

static void testClosingOrReopeningTheWindowReleasesWhatItHeld() {
  for (const bool reopen : {false, true}) {
    Host h;
    h.uiBridge()->fromUi("{\"t\":\"latch\",\"on\":true}");
    h.uiBridge()->fromUi(noteOn(60, 100));
    CHECK(rms(h.render({}, 24000, 512).left, 2000, 20000) > 0.001);
    if (reopen) h.uiBridge()->fromUi("{\"t\":\"hello\"}");
    else h.uiBridge()->closed();
    CHECK(rms(h.render({}, 96000, 512).left, 90000, 96000) < 1e-4);
  }
}

static void testAPresetLoadedJustBeforeTheWindowSendsPatchBIsStillToldToIt() {
  Host h;
  const char* names[4] = {"A", "B", "C", "D"};
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  size_t count = 0;
  const otomancer::FactoryPreset* presets = otomancer::factoryPresets(&count);
  CHECK(h.loadPreset(presets[1].loadKey));
  h.uiBridge()->fromUi(loadPatchLine(1, "{\"name\":\"B\"}", names));
  CHECK(ofType(h.uiBridge()->poll(), "patch").size() == 1);
}

static void testAChangeFromTheWindowMarksTheProjectAsChanged() {
  Host h;
  const char* names[4] = {"A", "B", "C", "D"};
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(h.dirtyMarks() == 0);
  h.uiBridge()->fromUi(loadPatchLine(0, "{\"name\":\"Loaded\"}", names));
  CHECK(h.dirtyMarks() == 1);
}

static void testTheStatusReportsVoicesAndThePatternWhileNotesSound() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi(noteOn(64, 100));
  h.render({}, 4096, 512);
  const auto st = ofType(h.uiBridge()->poll(), "status");
  CHECK(st.size() == 1);
  if (st.size() == 1) {
    CHECK(st[0]["activeVoices"].getWithDefault<int>(0) >= 1);
    CHECK(st[0]["peak"].getWithDefault<double>(0) > 0.0);
    CHECK(st[0]["pattern"]["playing"].getWithDefault<bool>(true) == false);
  }
  // unchanged: not repeated
  h.uiBridge()->fromUi("{\"t\":\"allNotesOff\"}");
  h.render({}, 96000, 512);
  h.uiBridge()->poll();  // the voices end, and the peak since the last poll is the tail's
  h.uiBridge()->poll();  // the peak falls back to nothing
  CHECK(ofType(h.uiBridge()->poll(), "status").empty());
}

static void testWindowCommandsNeverAllocateOnTheAudioThread() {
  Host h;
  float l[512], r[512];
  for (int i = 0; i < 4; ++i) h.block(nullptr, 0, 0, 512, l, r);
  for (int i = 0; i < 50; ++i) {  // queue the commands (main thread, allocation allowed), then process
    h.uiBridge()->fromUi(noteOn(40 + i % 20, 90));
    h.uiBridge()->fromUi(macroLine(i % 4, (i % 10) / 10.0));
    h.uiBridge()->fromUi("{\"t\":\"pitchBend\",\"value\":0.3}");
    h.uiBridge()->fromUi("{\"t\":\"modWheel\",\"value\":0.3}");
    h.uiBridge()->fromUi("{\"t\":\"transport\",\"play\":true}");
    h.uiBridge()->fromUi("{\"t\":\"latch\",\"on\":true}");
  }
  const long before = g_allocations;
  for (int i = 0; i < 8; ++i) h.block(nullptr, 0, static_cast<uint64_t>(i) * 512, 512, l, r);
  CHECK(g_allocations == before);
}

// Capture (docs/plugin-window.md, Morph): the audio thread freezes the blend, the window is told by `captured`.
static void testCaptureFreezesTheBlendAtTheMorphPositionAndTheWindowIsToldOnce() {
  Host h;
  schema::PatchBlob a, b;
  schema::setDefaults(a);
  schema::setDefaults(b);
  a.engine.oscA_level = 0.8f;
  b.engine.oscA_level = 0.0f;
  h.uiBridge()->fromUi(loadBlobLine(0, a, "{\"name\":\"A side\"}"));
  h.uiBridge()->fromUi(loadBlobLine(1, b, "{\"name\":\"B side\"}"));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi("{\"t\":\"morphEngage\"}");
  h.uiBridge()->fromUi("{\"t\":\"morphPosition\",\"value\":0.25}");
  h.uiBridge()->fromUi("{\"t\":\"capture\"}");
  CHECK(ofType(h.uiBridge()->poll(), "captured").empty());  // the audio thread has not run yet
  h.render({}, 512, 512);
  auto answers = ofType(h.uiBridge()->poll(), "captured");
  CHECK(answers.size() == 1);
  if (answers.size() != 1) return;
  CHECK(answers[0]["ok"].getWithDefault<bool>(false));
  const std::vector<uint8_t> bytes = unbase64(std::string(answers[0]["patch"].getString()));
  CHECK(bytes.size() == sizeof(schema::PatchBlob));
  if (bytes.size() != sizeof(schema::PatchBlob)) return;
  schema::PatchBlob frozen;
  std::memcpy(&frozen, bytes.data(), sizeof(frozen));
  CHECK_NEAR(frozen.engine.oscA_level, 0.6, 1e-3);  // a quarter of the way from 0.8 to 0
  CHECK(answers[0]["side"].getWithDefault<int>(-1) == 0);
  CHECK(answers[0]["dropped"].size() == 4);
  CHECK(ofType(h.uiBridge()->poll(), "captured").empty());  // told once
}

static void testCaptureAtTheMorphPositionEvenWhileTheHostIsNotProcessing() {
  Host h;
  schema::PatchBlob a, b;
  schema::setDefaults(a);
  schema::setDefaults(b);
  a.engine.oscA_level = 0.8f;
  b.engine.oscA_level = 0.0f;
  h.uiBridge()->fromUi(loadBlobLine(0, a, "{}"));
  h.uiBridge()->fromUi(loadBlobLine(1, b, "{}"));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi("{\"t\":\"morphEngage\"}");
  h.uiBridge()->fromUi("{\"t\":\"morphPosition\",\"value\":0.5}");
  h.uiBridge()->fromUi("{\"t\":\"capture\"}");
  h.flush(nullptr, 0);  // no audio ran: the glide to the position has not moved
  const auto answers = ofType(h.uiBridge()->poll(), "captured");
  CHECK(answers.size() == 1);
  if (answers.size() != 1) return;
  const std::vector<uint8_t> bytes = unbase64(std::string(answers[0]["patch"].getString()));
  schema::PatchBlob frozen;
  CHECK(bytes.size() == sizeof(frozen));
  if (bytes.size() != sizeof(frozen)) return;
  std::memcpy(&frozen, bytes.data(), sizeof(frozen));
  CHECK_NEAR(frozen.engine.oscA_level, 0.4, 1e-3);
}

static void testCaptureWithoutAnEngagedMorphIsAnsweredAsNothingCaptured() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->poll();
  h.uiBridge()->fromUi("{\"t\":\"capture\"}");
  h.render({}, 512, 512);
  const auto answers = ofType(h.uiBridge()->poll(), "captured");
  CHECK(answers.size() == 1 && answers[0]["ok"].getWithDefault<bool>(true) == false);
}

static void testCaptureDoesNotAllocateOnTheAudioThread() {
  Host h;
  schema::PatchBlob b;
  schema::setDefaults(b);
  h.uiBridge()->fromUi(loadBlobLine(1, b, "{}"));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->fromUi("{\"t\":\"morphEngage\"}");
  float l[512], r[512];
  for (int i = 0; i < 4; ++i) h.block(nullptr, 0, 0, 512, l, r);
  h.uiBridge()->fromUi("{\"t\":\"capture\"}");
  const long before = g_allocations;
  h.block(nullptr, 0, 2048, 512, l, r);
  CHECK(g_allocations == before);
  CHECK(ofType(h.uiBridge()->poll(), "captured").size() == 1);
}

static void testAFullQueueDropsCommandsInsteadOfBlocking() {
  Host h;
  for (int i = 0; i < 5000; ++i) h.uiBridge()->fromUi(noteOn(60, 100));
  Audio a = h.render({}, 4096, 512);  // drains what fitted; must come back
  CHECK(a.left.size() == 4096);
}

// The editor (docs/plugin-window.md, Editor and undo): a parameter the player edits sounds at once, through the audio thread.
static void testAParameterEditedInTheWindowReachesTheEngineThroughTheAudioThread() {
  Host h;
  const float before = h.instrument()->engine().effectiveParam(11);  // oscA.level
  h.uiBridge()->fromUi("{\"t\":\"param\",\"id\":11,\"value\":33}");
  CHECK(h.instrument()->engine().effectiveParam(11) == before);  // queued, not applied from the main thread
  h.render({}, 512, 512);
  CHECK_NEAR(h.instrument()->engine().effectiveParam(11), 33.0, 1e-4);
  // An id or a value that is not one changes nothing.
  h.uiBridge()->fromUi("{\"t\":\"param\",\"id\":999,\"value\":5}");
  h.uiBridge()->fromUi("{\"t\":\"param\",\"id\":11,\"value\":\"loud\"}");
  h.uiBridge()->fromUi("{\"t\":\"param\",\"id\":-1,\"value\":5}");
  h.render({}, 512, 512);
  CHECK_NEAR(h.instrument()->engine().effectiveParam(11), 33.0, 1e-4);
}

// Undo: the window hands its stack over as opaque text and takes it back when it opens again (ADR 0005).
static std::string undoLine(const std::string& data) {
  choc::value::Value m = choc::value::createObject("");
  m.addMember("t", "undo");
  m.addMember("data", data);
  return choc::json::toString(m);
}

static void testTheUndoStackSurvivesClosingAndReopeningTheWindow() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  auto first = ofType(h.uiBridge()->poll(), "state");
  CHECK(first.size() == 1 && !first[0].hasObjectMember("undo"));  // a new instance has no stack
  const std::string data = "{\"v\":1,\"opaque\":[\"\\u00e8\",1,2]}";
  h.uiBridge()->fromUi(undoLine(data));
  h.uiBridge()->closed();
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  auto again = ofType(h.uiBridge()->poll(), "state");
  CHECK(again.size() == 1);
  if (again.size() != 1) return;
  CHECK(again[0].hasObjectMember("undo") && std::string(again[0]["undo"].getString()) == data);
  // The latest stack replaces the earlier one, and an empty one clears it.
  h.uiBridge()->fromUi(undoLine("second"));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(std::string(ofType(h.uiBridge()->poll(), "state")[0]["undo"].getString()) == "second");
  h.uiBridge()->fromUi(undoLine(""));
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(!ofType(h.uiBridge()->poll(), "state")[0].hasObjectMember("undo"));
}

static void testTheUndoStackIsNeverSavedInTheProjectAndAReopenedProjectStartsEmpty() {
  std::vector<uint8_t> bare, withStack;
  {
    Host h;
    CHECK(h.saveState(bare));
  }
  {
    Host h;
    h.uiBridge()->fromUi(undoLine("a stack the project must not hold"));
    CHECK(h.saveState(withStack));
    CHECK(bare == withStack);
    CHECK(h.dirtyMarks() == 0);  // keeping it is not a change to the project
  }
  Host reopened;  // the project opened again: a new instance
  CHECK(reopened.loadState(withStack));
  reopened.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(!ofType(reopened.uiBridge()->poll(), "state")[0].hasObjectMember("undo"));
}

static void testAnUndoStackThatIsTooLargeOrNotTextIsRefused() {
  Host h;
  h.uiBridge()->fromUi(undoLine("kept"));
  h.uiBridge()->fromUi(undoLine(std::string((16u << 20) + 1, 'x')));
  h.uiBridge()->fromUi("{\"t\":\"undo\",\"data\":5}");
  h.uiBridge()->fromUi("{\"t\":\"undo\"}");
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(std::string(ofType(h.uiBridge()->poll(), "state")[0]["undo"].getString()) == "kept");
}

#if defined(__linux__) || defined(__APPLE__)
// Where the per-user folder is for this test: under a folder of its own, never the developer's. XDG_DATA_HOME on Linux, HOME on macOS
// (~/Library/Application Support/Otomancer).
namespace {
const std::filesystem::path kDataHome = std::filesystem::temp_directory_path() / ("otomancer_window_test_" + std::to_string(getpid()));
#if defined(__APPLE__)
const std::filesystem::path kUserFolder = kDataHome / "Library" / "Application Support" / "Otomancer";
#else
const std::filesystem::path kUserFolder = kDataHome / "Otomancer";
#endif
}  // namespace

#if defined(__linux__)
// The window's size is remembered per machine, not per instance or project (docs/plugin-window.md, Size).
namespace {
const std::filesystem::path kSizeFile = kUserFolder / "window.json";

struct Size {
  uint32_t w = 0, h = 0;
};
// A new instance's window as a Plugin host opens it: created, asked its size, perhaps resized, destroyed.
Size openWindow(const Size* resizeTo = nullptr) {
  Host h;
  const clap_plugin_gui* gui = h.guiExt();
  Size size;
  CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
  CHECK(gui->get_size(h.plugin(), &size.w, &size.h));
  if (resizeTo) CHECK(gui->set_size(h.plugin(), resizeTo->w, resizeTo->h));
  gui->destroy(h.plugin());
  return size;
}
}  // namespace

static void testTheWindowHasAMinimumSize() {
  Host h;
  const clap_plugin_gui* gui = h.guiExt();
  CHECK(gui->can_resize(h.plugin()));
  uint32_t w = 100, ht = 100;
  CHECK(gui->adjust_size(h.plugin(), &w, &ht));
  CHECK(w == 800 && ht == 480);
  w = 1400, ht = 900;
  CHECK(gui->adjust_size(h.plugin(), &w, &ht));
  CHECK(w == 1400 && ht == 900);
}

static void testTheWindowReopensAtTheLastSizeOnThisMachine() {
  std::filesystem::remove_all(kDataHome);
  Size size = openWindow();
  CHECK(size.w == 960 && size.h == 600);
  CHECK(!std::filesystem::exists(kSizeFile));  // nothing resized, nothing written
  const Size chosen{1234, 777};
  openWindow(&chosen);
  size = openWindow();
  CHECK(size.w == 1234 && size.h == 777);
  const Size tiny{10, 10};
  openWindow(&tiny);
  size = openWindow();
  CHECK(size.w == 800 && size.h == 480);
  std::filesystem::remove_all(kDataHome);
}

static void testADamagedSizeFileIsIgnored() {
  std::filesystem::create_directories(kSizeFile.parent_path());
  for (const char* text : {"", "not json", "[1,2]", "{\"width\":\"wide\",\"height\":600}", "{\"width\":-5,\"height\":600}", "{\"width\":1e12,\"height\":600}", "{\"width\":1e30,\"height\":600}"}) {
    std::ofstream(kSizeFile) << text;
    const Size size = openWindow();
    CHECK(size.w == 960 && size.h == 600);
  }
  std::filesystem::remove_all(kDataHome);
}
#endif  // __linux__: the window's size

// The Library on disk, as the page reaches it (docs/library.md, Storage): requests from the window, answers and change notices.
namespace {
std::string libraryLine(int id, const char* op, const std::string& rest = "") {
  return "{\"t\":\"library\",\"op\":\"" + std::string(op) + "\",\"id\":" + std::to_string(id) + rest + "}";
}
std::vector<choc::value::Value> answers(Host& h, int id) {
  std::vector<choc::value::Value> found;
  for (auto& v : ofType(h.uiBridge()->poll(), "libraryResult"))
    if (v["id"].getWithDefault<int>(-1) == id) found.push_back(std::move(v));
  return found;
}
bool saved(Host& h, int id, const std::string& entry) {
  h.uiBridge()->fromUi(libraryLine(id, "put", ",\"store\":\"entries\",\"value\":" + entry));
  const auto r = answers(h, id);
  return r.size() == 1 && r[0]["ok"].getWithDefault<bool>(false);
}
size_t stored(Host& h, int id, const char* store = "entries") {
  h.uiBridge()->fromUi(libraryLine(id, "getAll", std::string(",\"store\":\"") + store + "\""));
  size_t count = 0;
  for (const auto& r : answers(h, id)) count += r["items"].size();
  return count;
}
bool noticed(Host& h) {
  for (int i = 0; i < 100; ++i) {
    if (!ofType(h.uiBridge()->poll(), "libraryChanged").empty()) return true;
    usleep(10000);
  }
  return false;
}
const std::filesystem::path kLibrary = kUserFolder / "Library";
}  // namespace

static void testTheWindowSavesAndReadsLibraryEntriesAsFilesInThePerUserFolder() {
  std::filesystem::remove_all(kLibrary);
  Host h;
  CHECK(stored(h, 1) == 0);
  CHECK(saved(h, 2, "{\"id\":\"e1\",\"label\":{\"name\":\"Dust\",\"favourite\":false}}"));
  CHECK(std::filesystem::exists(kLibrary / "entries" / "e1.json"));
  CHECK(stored(h, 3) == 1);
  h.uiBridge()->fromUi(libraryLine(4, "getAll", ",\"store\":\"entries\""));
  const auto r = answers(h, 4);
  CHECK(r.size() == 1 && r[0]["items"][0]["label"]["name"].getString() == std::string("Dust"));
  h.uiBridge()->fromUi(libraryLine(5, "delete", ",\"store\":\"entries\",\"key\":\"e1\""));
  CHECK(answers(h, 5).size() == 1 && stored(h, 6) == 0);
  CHECK(saved(h, 7, "{\"id\":\"a\"}") && saved(h, 8, "{\"id\":\"b\"}") && saved(h, 9, "{\"id\":\"c\"}"));
  h.uiBridge()->fromUi(libraryLine(10, "deleteMany", ",\"store\":\"entries\",\"keys\":[\"a\",\"b\"]"));
  CHECK(answers(h, 10).size() == 1 && stored(h, 11) == 1);
  h.uiBridge()->fromUi(libraryLine(13, "put", ",\"store\":\"generations\",\"value\":{\"id\":\"g1\"}"));
  CHECK(answers(h, 13).size() == 1 && stored(h, 14, "generations") == 1);
  h.uiBridge()->fromUi(libraryLine(15, "clear", ",\"store\":\"generations\""));
  CHECK(answers(h, 15).size() == 1 && stored(h, 16, "generations") == 0 && stored(h, 17) >= 1);
}

static void testALibraryRequestThatCannotBeServedIsAnsweredAsFailed() {
  Host h;
  h.uiBridge()->fromUi(libraryLine(1, "put", ",\"store\":\"nowhere\",\"value\":{\"id\":\"x\"}"));
  auto r = answers(h, 1);
  CHECK(r.size() == 1 && !r[0]["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(libraryLine(2, "put", ",\"store\":\"entries\",\"value\":5"));
  r = answers(h, 2);
  CHECK(r.size() == 1 && !r[0]["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(libraryLine(3, "teleport"));
  r = answers(h, 3);
  CHECK(r.size() == 1 && !r[0]["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi("{\"t\":\"library\",\"op\":\"getAll\"}");  // no id: nobody to answer
  CHECK(ofType(h.uiBridge()->poll(), "libraryResult").empty());
}

static void testADamagedLibraryFileIsReportedAndTheRestStillLoads() {
  std::filesystem::remove_all(kLibrary);
  Host h;
  CHECK(saved(h, 1, "{\"id\":\"ok\"}"));
  std::ofstream(kLibrary / "entries" / "broken.json") << "{\"id\":";
  h.uiBridge()->fromUi(libraryLine(2, "getAll", ",\"store\":\"entries\""));
  const auto r = answers(h, 2);
  CHECK(r.size() == 1);
  if (r.size() == 1) {
    CHECK(r[0]["items"].size() == 1);
    CHECK(r[0]["damaged"].size() == 1 && r[0]["damaged"][0].getString() == std::string("broken.json"));
  }
}

static void testALargeLibraryComesInChunksTheLastOfWhichEndsIt() {
  std::filesystem::remove_all(kLibrary);
  Host h;
  const std::string filler(40000, 'x');
  for (int i = 0; i < 100; ++i) CHECK(saved(h, 100 + i, "{\"id\":\"big" + std::to_string(i) + "\",\"pad\":\"" + filler + "\"}"));
  h.uiBridge()->fromUi(libraryLine(1, "getAll", ",\"store\":\"entries\""));
  size_t items = 0, done = 0, chunks = 0;
  for (int polls = 0; polls < 50 && done == 0; ++polls)
    for (const auto& r : ofType(h.uiBridge()->poll(), "libraryResult")) {
      ++chunks;
      items += r["items"].size();
      if (r["done"].getWithDefault<bool>(false)) ++done;
    }
  CHECK(items == 100 && done == 1 && chunks > 1);
}

static void testAnEntrySavedInOneInstanceShowsAtOnceInAnotherAndNotInItself() {
  std::filesystem::remove_all(kLibrary);
  Host a, b;
  a.uiBridge()->fromUi("{\"t\":\"hello\"}");
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(stored(a, 1) == 0 && stored(b, 1) == 0);  // both have opened the Library
  CHECK(saved(a, 2, "{\"id\":\"shared\",\"label\":{\"name\":\"Moon\"}}"));
  CHECK(noticed(b));
  CHECK(stored(b, 3) == 1);
  CHECK(ofType(a.uiBridge()->poll(), "libraryChanged").empty());  // its own write
  usleep(100000);
  CHECK(ofType(a.uiBridge()->poll(), "libraryChanged").empty());
  CHECK(ofType(b.uiBridge()->poll(), "libraryChanged").empty());  // told once
}

static void testFactoryFavouritesAreSharedToo() {
  std::filesystem::remove_all(kLibrary);
  Host a, b;
  a.uiBridge()->fromUi("{\"t\":\"hello\"}");
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  b.uiBridge()->fromUi(libraryLine(1, "getFavourites"));
  auto r = answers(b, 1);
  CHECK(r.size() == 1 && r[0]["value"].isVoid());
  a.uiBridge()->fromUi(libraryLine(2, "putFavourites", ",\"value\":[\"factory:init\"]"));
  CHECK(answers(a, 2).size() == 1);
  CHECK(noticed(b));
  b.uiBridge()->fromUi(libraryLine(3, "getFavourites"));
  r = answers(b, 3);
  CHECK(r.size() == 1 && r[0]["value"].size() == 1 && r[0]["value"][0].getString() == std::string("factory:init"));
}

static void testAnExportFromTheWindowIsSavedAsAFileAndItsPathIsReturned() {
  const std::filesystem::path downloads = kLibrary.parent_path() / "downloads";
  std::filesystem::remove_all(downloads);
  setenv("XDG_DOWNLOAD_DIR", downloads.c_str(), 1);
  Host h;
  h.uiBridge()->fromUi(libraryLine(1, "export", ",\"name\":\"otomancer-library.json\",\"text\":\"{\\\"entries\\\":[]}\""));
  const auto r = answers(h, 1);
  CHECK(r.size() == 1 && r[0]["ok"].getWithDefault<bool>(false));
  if (r.size() == 1) CHECK(std::string(r[0]["value"].getString()) == (downloads / "otomancer-library.json").string());
  std::ifstream in(downloads / "otomancer-library.json");
  std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  CHECK(text == "{\"entries\":[]}");
  h.uiBridge()->fromUi(libraryLine(2, "export", ",\"name\":\"x.json\""));  // no text
  CHECK(!answers(h, 2)[0]["ok"].getWithDefault<bool>(true));
  unsetenv("XDG_DOWNLOAD_DIR");
}

static void testClosingTheWindowStopsWatchingTheLibrary() {
  std::filesystem::remove_all(kLibrary);
  Host a, b;
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(stored(b, 1) == 0);
  b.uiBridge()->closed();
  CHECK(saved(a, 2, "{\"id\":\"x\"}"));
  usleep(100000);
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(ofType(b.uiBridge()->poll(), "libraryChanged").empty());
}

// The settings (docs/plugin-midi.md): one file in the per-user folder, shared by every instance, with the MIDI learn bindings
// applied by the native side whether or not a window is open.
namespace {
const std::filesystem::path kSettings = kUserFolder / "settings.json";
std::string settingsLine(int id, const char* op, const std::string& rest = "") {
  return "{\"t\":\"settings\",\"op\":\"" + std::string(op) + "\",\"id\":" + std::to_string(id) + rest + "}";
}
std::vector<choc::value::Value> settingsAnswers(Host& h, int id) {
  std::vector<choc::value::Value> found;
  for (auto& v : ofType(h.uiBridge()->poll(), "settingsResult"))
    if (v["id"].getWithDefault<int>(-1) == id) found.push_back(std::move(v));
  return found;
}
bool settingsSaved(Host& h, int id, const std::string& object) {
  h.uiBridge()->fromUi(settingsLine(id, "put", ",\"value\":" + object));
  const auto r = settingsAnswers(h, id);
  return r.size() == 1 && r[0]["ok"].getWithDefault<bool>(false);
}
// Macro 1 as a CC moves it: the controller starts at 0, where Macro 1 is, so pickup takes it at once.
double macro1After(Host& h, int cc, int value) {
  h.render({{0, Event::Midi, 0xB0, cc, 0}, {1, Event::Midi, 0xB0, cc, value}}, 256, 256);
  double v = -1.0;
  h.params()->get_value(h.plugin(), 0, &v);
  return v;
}
// Waits for what a poll of the file by the settings thread brings (another process wrote it).
template <class F>
bool eventually(F&& f) {
  for (int i = 0; i < 300; ++i) {
    if (f()) return true;
    usleep(10000);
  }
  return false;
}
}  // namespace

static void testTheSettingsAreOneFileSharedByEveryInstanceAndSurviveARestart() {
  std::filesystem::remove_all(kDataHome);
  {
    Host a, b;
    a.uiBridge()->fromUi("{\"t\":\"hello\"}");
    b.uiBridge()->fromUi("{\"t\":\"hello\"}");
    a.uiBridge()->fromUi(settingsLine(1, "get"));
    auto r = settingsAnswers(a, 1);
    CHECK(r.size() == 1 && r[0]["ok"].getWithDefault<bool>(false) && r[0]["value"].isVoid());  // none yet
    CHECK(settingsSaved(a, 2, "{\"version\":1,\"language\":\"it\",\"midiBindings\":[30,null,18,19,20]}"));
    CHECK(std::filesystem::exists(kSettings));
    // b was told, and a was not told of its own write
    const auto changed = ofType(b.uiBridge()->poll(), "settingsChanged");
    CHECK(changed.size() == 1 && changed[0]["value"]["language"].getString() == std::string("it"));
    CHECK(ofType(a.uiBridge()->poll(), "settingsChanged").empty());
    b.uiBridge()->fromUi(settingsLine(3, "get"));
    r = settingsAnswers(b, 3);
    CHECK(r.size() == 1 && r[0]["value"]["midiBindings"].size() == 5);
    // the binding applies to both instances at once, with no window needed
    CHECK(macro1After(a, 16, 100) == 0.0);  // CC 16 no longer drives Macro 1
    CHECK(macro1After(b, 30, 100) == 100.0 / 127.0);
    CHECK(macro1After(a, 30, 90) == 90.0 / 127.0);
  }
  // restarting the DAW: a new instance reads the file
  Host c;
  CHECK(macro1After(c, 16, 100) == 0.0);
  CHECK(macro1After(c, 30, 100) == 100.0 / 127.0);
  c.uiBridge()->fromUi(settingsLine(4, "get"));
  const auto r = settingsAnswers(c, 4);
  CHECK(r.size() == 1 && r[0]["value"]["language"].getString() == std::string("it"));
}

static void testAChangeToTheFileByAnotherProcessReachesInstancesWithNoWindow() {
  std::filesystem::remove_all(kDataHome);
  Host a;
  // Macro 2 answers CC 17 by default; once the file says otherwise it must not, though a's window was never opened.
  auto macro2Moves = [&] {
    a.clearSent();
    a.render({{0, Event::Midi, 0xB0, 17, 0}}, 256, 256);
    size_t n = 0;
    for (const OutEvent& e : a.sent()) n += e.type == CLAP_EVENT_PARAM_VALUE && e.id == 1;
    return n;
  };
  CHECK(macro2Moves() == 1);
  Host b;
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  std::filesystem::create_directories(kSettings.parent_path());
  std::ofstream(kSettings) << "{\"version\":1,\"midiBindings\":[null,null,null,null,null]}";  // by hand, or another Plugin host
  CHECK(eventually([&] { return !ofType(b.uiBridge()->poll(), "settingsChanged").empty(); }));  // b's window is told
  CHECK(eventually([&] { return macro2Moves() == 0; }));                                            // and a, with none, applies it
}

static void testADamagedOrForeignSettingsFileMeansTheDefaultsAndIsNeverFatal() {
  std::filesystem::remove_all(kDataHome);
  std::filesystem::create_directories(kSettings.parent_path());
  for (const char* text : {"", "not json", "[1,2]", "{\"midiBindings\":\"nope\"}", "{\"midiBindings\":[999,\"x\",1,64,20.5]}"}) {
    std::ofstream(kSettings) << text;
    Host h;
    h.uiBridge()->fromUi(settingsLine(1, "get"));
    const auto r = settingsAnswers(h, 1);
    CHECK(r.size() == 1 && r[0]["ok"].getWithDefault<bool>(false));
    const bool objectText = std::string(text).find("midiBindings") != std::string::npos;
    if (!objectText) CHECK(r[0]["value"].isVoid());
    if (std::string(text).find("nope") != std::string::npos || !objectText) CHECK(macro1After(h, 16, 100) == 100.0 / 127.0);
  }
  Host h;
  CHECK(!settingsSaved(h, 2, "5"));  // only an object is a settings file
  CHECK(!settingsSaved(h, 3, "null"));
  h.uiBridge()->fromUi(settingsLine(4, "put"));
  CHECK(!settingsAnswers(h, 4)[0]["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(settingsLine(5, "teleport"));
  CHECK(!settingsAnswers(h, 5)[0]["ok"].getWithDefault<bool>(true));
}


// The provider keys (docs/privacy.md, Plugin): kept by the native side, in the keychain or a private file. These tests never reach a real
// keychain (OTOMANCER_KEYCHAIN=off, set in main), so the file is what is under test; the keychain is tested with a fake in key_vault_test.
namespace {
const std::filesystem::path kKeysFile = kUserFolder / "keys.json";
std::string keysLine(int id, const char* op, const std::string& rest = "") {
  return "{\"t\":\"keys\",\"op\":\"" + std::string(op) + "\",\"id\":" + std::to_string(id) + rest + "}";
}
// The answer to one keys request (it comes from a worker thread, so a poll or two may pass first).
bool keysAnswer(Host& h, int id, choc::value::Value& out) {
  return eventually([&] {
    for (auto& v : ofType(h.uiBridge()->poll(), "keysResult"))
      if (v["id"].getWithDefault<int>(-1) == id) {
        out = std::move(v);
        return true;
      }
    return false;
  });
}
}  // namespace

static void testTheKeysAreSavedInAPrivateFileAndEveryInstanceReadsThem() {
  std::filesystem::remove_all(kDataHome);
  const std::string keys = "{\"version\":1,\"keys\":{\"openai\":\"sk-plugin-0001\"}}";
  choc::value::Value r;
  {
    Host a;
    a.uiBridge()->fromUi("{\"t\":\"hello\"}");
    a.uiBridge()->fromUi(keysLine(1, "get"));
    CHECK(keysAnswer(a, 1, r) && r["ok"].getWithDefault<bool>(false) && r["value"].isVoid());  // no keys yet
    a.uiBridge()->fromUi(keysLine(2, "put", ",\"value\":" + choc::json::getEscapedQuotedString(keys)));
    CHECK(keysAnswer(a, 2, r) && r["ok"].getWithDefault<bool>(false) && std::string(r["where"].getString()) == "file");
  }
  struct stat st {};
  CHECK(::stat(kKeysFile.c_str(), &st) == 0 && (st.st_mode & 0777) == 0600);
  Host b;  // a restarted DAW, another instance
  b.uiBridge()->fromUi("{\"t\":\"hello\"}");
  b.uiBridge()->fromUi(keysLine(1, "get"));
  CHECK(keysAnswer(b, 1, r) && std::string(r["value"].getString()) == keys && std::string(r["where"].getString()) == "file");
  b.uiBridge()->fromUi(keysLine(2, "delete"));
  CHECK(keysAnswer(b, 2, r) && r["ok"].getWithDefault<bool>(false));
  CHECK(!std::filesystem::exists(kKeysFile));
  b.uiBridge()->fromUi(keysLine(3, "get"));
  CHECK(keysAnswer(b, 3, r) && r["value"].isVoid());
}

static void testAKeysRequestThatIsNotUnderstoodIsAnsweredAsFailedAndSavesNothing() {
  std::filesystem::remove_all(kDataHome);
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  choc::value::Value r;
  h.uiBridge()->fromUi(keysLine(1, "put"));  // no value
  CHECK(keysAnswer(h, 1, r) && !r["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(keysLine(2, "put", ",\"value\":5"));  // not text
  CHECK(keysAnswer(h, 2, r) && !r["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(keysLine(3, "teleport"));
  CHECK(keysAnswer(h, 3, r) && !r["ok"].getWithDefault<bool>(true));
  h.uiBridge()->fromUi(keysLine(4, "put", ",\"value\":" + choc::json::getEscapedQuotedString(std::string(2 * 1024 * 1024, 'k'))));  // too large
  CHECK(keysAnswer(h, 4, r) && !r["ok"].getWithDefault<bool>(true));
  CHECK(!std::filesystem::exists(kKeysFile));
}

static void testAnAnswerForAWindowThatIsGoneIsNeverGivenToTheNextOne() {
  std::filesystem::remove_all(kDataHome);
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->fromUi(keysLine(1, "get"));
  h.uiBridge()->closed();  // the request is answered by the worker after this, or before: either way the next window must not see it
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  usleep(200000);
  CHECK(ofType(h.uiBridge()->poll(), "keysResult").empty());
  choc::value::Value r;
  h.uiBridge()->fromUi(keysLine(1, "get"));  // the new page numbers its requests from 1 again
  CHECK(keysAnswer(h, 1, r) && r["ok"].getWithDefault<bool>(false));
}

// Closing the window during a Generation cancels it (the page and its calls go with the helper process); the instance keeps what the
// page said it was running, so that the next window shows it as interrupted. Once.
static void testAGenerationRunningWhenTheWindowClosesIsHandedToTheNextWindowOnce() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  const std::string turn = "{\"id\":\"g1\",\"text\":\"glassy rain\",\"count\":2}";
  h.uiBridge()->fromUi("{\"t\":\"running\",\"data\":" + choc::json::getEscapedQuotedString(turn) + "}");
  h.uiBridge()->closed();
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  auto again = ofType(h.uiBridge()->poll(), "state");
  CHECK(again.size() == 1 && again[0].hasObjectMember("interrupted") && std::string(again[0]["interrupted"].getString()) == turn);
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(!ofType(h.uiBridge()->poll(), "state")[0].hasObjectMember("interrupted"));  // shown once
}

static void testAGenerationThatEndedIsNotInterruptedAndTheStateIsNeverInTheProject() {
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->fromUi("{\"t\":\"running\",\"data\":\"{\\\"id\\\":\\\"g1\\\"}\"}");
  h.uiBridge()->fromUi("{\"t\":\"running\",\"data\":null}");  // it ended
  h.uiBridge()->closed();
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(!ofType(h.uiBridge()->poll(), "state")[0].hasObjectMember("interrupted"));
  // A note that is too large, or not text, is ignored; a reopened project (a new instance) has none.
  h.uiBridge()->fromUi("{\"t\":\"running\",\"data\":" + choc::json::getEscapedQuotedString(std::string(200 * 1024, 'x')) + "}");
  h.uiBridge()->fromUi("{\"t\":\"running\",\"data\":5}");
  h.uiBridge()->closed();
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  CHECK(!ofType(h.uiBridge()->poll(), "state")[0].hasObjectMember("interrupted"));
}

static void testLearnThroughTheWindowTellsWhichCCArrivedAndClosingTheWindowCancelsIt() {
  std::filesystem::remove_all(kDataHome);
  Host h;
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.uiBridge()->fromUi("{\"t\":\"learn\",\"target\":1}");
  h.render({{0, Event::Midi, 0xB0, 64, 127}, {5, Event::Midi, 0xB0, 77, 10}}, 256, 256);
  const auto learned = ofType(h.uiBridge()->poll(), "learned");
  CHECK(learned.size() == 1 && learned[0]["cc"].getWithDefault<int>(-1) == 77 && learned[0]["target"].getWithDefault<int>(-1) == 1 &&
        !learned[0]["reserved"].getWithDefault<bool>(true));
  // a reserved CC while armed is reported as such, and learning stays armed
  h.uiBridge()->fromUi("{\"t\":\"learn\",\"target\":0}");
  h.render({{300, Event::Midi, 0xB0, 1, 5}}, 512, 256);
  auto again = ofType(h.uiBridge()->poll(), "learned");
  CHECK(again.size() == 1 && again[0]["reserved"].getWithDefault<bool>(false) && again[0]["cc"].getWithDefault<int>(-1) == 1);
  h.uiBridge()->fromUi("{\"t\":\"learn\",\"target\":null}");
  h.render({{600, Event::Midi, 0xB0, 78, 5}}, 768, 256);
  CHECK(ofType(h.uiBridge()->poll(), "learned").empty());
  // closing the window cancels a learn it left armed
  h.uiBridge()->fromUi("{\"t\":\"learn\",\"target\":3}");
  h.uiBridge()->closed();
  h.uiBridge()->fromUi("{\"t\":\"hello\"}");
  h.render({{900, Event::Midi, 0xB0, 79, 5}}, 1024, 256);
  CHECK(ofType(h.uiBridge()->poll(), "learned").empty());
  h.uiBridge()->fromUi("{\"t\":\"learn\",\"target\":9}");  // no such target: nothing is armed
  h.render({{1100, Event::Midi, 0xB0, 80, 5}}, 1280, 256);
  CHECK(ofType(h.uiBridge()->poll(), "learned").empty());
}

static void testALearnedCCMovesTheHostParameterWithTheWindowClosed() {
  std::filesystem::remove_all(kDataHome);
  Host h;
  CHECK(settingsSaved(h, 1, "{\"version\":1,\"midiBindings\":[null,null,null,31,null]}"));
  h.uiBridge()->closed();
  h.render({{0, Event::Midi, 0xB0, 31, 0}, {1, Event::Midi, 0xB0, 31, 127}}, 256, 256);
  double v = 0.0;
  h.params()->get_value(h.plugin(), 3, &v);
  CHECK(v == 1.0);
  size_t moves = 0;
  for (const OutEvent& e : h.sent()) moves += e.type == CLAP_EVENT_PARAM_VALUE && e.id == 3;
  CHECK(moves == 2);  // the DAW hears it, so it records it
}
// Through the CLAP entry points, for a host that has no `clap.timer-support`: Linux has no timer of its own to drive the window (every host
// there that has one offers timers), so `create` says no; Windows, which has one, is in webview2_window_test with a real window.
#if defined(__linux__)
static void testAHostWithNoTimerSupportGetsNoWindowWhereThePlatformHasNoTimerOfItsOwn() {
  Host h;
  h.offerTimerSupport(false);
  const clap_plugin_gui* gui = h.guiExt();
  CHECK(gui != nullptr);
  const char* api = nullptr;
  bool floating = true;
  CHECK(gui->get_preferred_api(h.plugin(), &api, &floating) && api);
  CHECK(!gui->create(h.plugin(), api, false));
  CHECK(!h.timerRegistered());  // nothing was asked of a timer the host does not have
}
#endif

#endif

int main() {
#if defined(__linux__) || defined(__APPLE__)
#if defined(__APPLE__)
  setenv("HOME", kDataHome.c_str(), 1);  // never the developer's own
#else
  setenv("XDG_DATA_HOME", kDataHome.c_str(), 1);  // never the developer's own
#endif
  setenv("OTOMANCER_KEYCHAIN", "off", 1);         // nor the developer's keychain
#if defined(__linux__)
  testAHostWithNoTimerSupportGetsNoWindowWhereThePlatformHasNoTimerOfItsOwn();
  testTheWindowHasAMinimumSize();
  testTheWindowReopensAtTheLastSizeOnThisMachine();
  testADamagedSizeFileIsIgnored();
#endif
  testTheWindowSavesAndReadsLibraryEntriesAsFilesInThePerUserFolder();
  testALibraryRequestThatCannotBeServedIsAnsweredAsFailed();
  testADamagedLibraryFileIsReportedAndTheRestStillLoads();
  testALargeLibraryComesInChunksTheLastOfWhichEndsIt();
  testAnEntrySavedInOneInstanceShowsAtOnceInAnotherAndNotInItself();
  testFactoryFavouritesAreSharedToo();
  testAnExportFromTheWindowIsSavedAsAFileAndItsPathIsReturned();
  testClosingTheWindowStopsWatchingTheLibrary();
  testTheSettingsAreOneFileSharedByEveryInstanceAndSurviveARestart();
  testAChangeToTheFileByAnotherProcessReachesInstancesWithNoWindow();
  testADamagedOrForeignSettingsFileMeansTheDefaultsAndIsNeverFatal();
  testLearnThroughTheWindowTellsWhichCCArrivedAndClosingTheWindowCancelsIt();
  testALearnedCCMovesTheHostParameterWithTheWindowClosed();
  testTheKeysAreSavedInAPrivateFileAndEveryInstanceReadsThem();
  testAKeysRequestThatIsNotUnderstoodIsAnsweredAsFailedAndSavesNothing();
  testAnAnswerForAWindowThatIsGoneIsNeverGivenToTheNextOne();
  testAGenerationRunningWhenTheWindowClosesIsHandedToTheNextWindowOnce();
  testAGenerationThatEndedIsNotInterruptedAndTheStateIsNeverInTheProject();
#endif
  testHelloAnswersWithTheStateOfAFreshInstance();
  testHelloTellsTheMorphTheInstanceHolds();
  testAProjectStateLoadedMeanwhileReachesTheWindowWithItsMorph();
  testHelloAnswersWithThePatchAndMacroPositionsTheInstanceHolds();
  testNotesFromTheWindowSoundAndStopThroughTheAudioThread();
  testTheWindowMovesAMacroAndTheHostRecordsItAsOneGesture();
  testAMacroMovedWhileTheHostIsNotProcessingIsAWholeGestureInTheFlushes();
  testAutomationAndCCsReachTheWindowOnceAndNotAsItsOwnEcho();
  testAPatchFromTheWindowIsKeptForTheProjectAndRenamesTheMacros();
  testAPatchLineThatIsDamagedOrIncompleteChangesNothing();
  testLinesThatAreNotUnderstoodChangeNothing();
  testAFactoryPresetFromTheHostReachesTheOpenWindow();
  testOpeningTheWindowLeavesAMorphAsItIs();
  testAfterAPatchLoadedInTheWindowItIsToldTheMacroPositionsTheHostKeeps();
  testAPatchFromTheHostCarriesItsMacroPositionsAndMayHaveNoJson();
  testAQueuedMoveIsNeverEchoedBackWhileNewerOnesWait();
  testReleasingTheKnobEndsTheGestureAtOnce();
  testClosingOrReopeningTheWindowReleasesWhatItHeld();
  testAPresetLoadedJustBeforeTheWindowSendsPatchBIsStillToldToIt();
  testAChangeFromTheWindowMarksTheProjectAsChanged();
  testTheStatusReportsVoicesAndThePatternWhileNotesSound();
  testWindowCommandsNeverAllocateOnTheAudioThread();
  testCaptureFreezesTheBlendAtTheMorphPositionAndTheWindowIsToldOnce();
  testCaptureAtTheMorphPositionEvenWhileTheHostIsNotProcessing();
  testCaptureWithoutAnEngagedMorphIsAnsweredAsNothingCaptured();
  testCaptureDoesNotAllocateOnTheAudioThread();
  testAFullQueueDropsCommandsInsteadOfBlocking();
  testAParameterEditedInTheWindowReachesTheEngineThroughTheAudioThread();
  testTheUndoStackSurvivesClosingAndReopeningTheWindow();
  testTheUndoStackIsNeverSavedInTheProjectAndAReopenedProjectStartsEmpty();
  testAnUndoStackThatIsTooLargeOrNotTextIsRefused();
  return finish();
}
