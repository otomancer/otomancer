// The render tool's event script: parsing, and the standard loudness test signal of docs/factory-patches.md.
#include <string>

#include "check.h"
#include "event_script.h"

using namespace llmsynth::render;

static void testParsesNotesInSecondsAndFrames() {
  Script s;
  std::string err;
  const char* text =
      "# a comment\n"
      "\n"
      "0 on 60 100\n"
      "0.5 on 64 90   # inline comment\n"
      "@48000 off 60\n"
      "2.0 off 64\n"
      "until 3\n";
  CHECK(parseEventScript(text, 48000.0, &s, &err));
  CHECK(s.events.size() == 4);
  CHECK(s.events[0].frame == 0 && s.events[0].kind == Event::On && s.events[0].note == 60 && s.events[0].velocity == 100);
  CHECK(s.events[1].frame == 24000 && s.events[1].note == 64 && s.events[1].velocity == 90);
  CHECK(s.events[2].frame == 48000 && s.events[2].kind == Event::Off && s.events[2].note == 60);
  CHECK(s.events[3].frame == 96000);
  CHECK(s.untilFrame == 144000);
}

static void testTransportEventsAndTheStandardSignalOfAPattern() {
  Script s;
  std::string err;
  CHECK(parseEventScript("0 play\n@96000 stop\nuntil 3\n", 48000.0, &s, &err));
  CHECK(s.events.size() == 2 && s.events[0].kind == Event::Play && s.events[1].kind == Event::Stop && s.events[1].frame == 96000);
  Script again;
  CHECK(parseEventScript(formatEventScript(s), 48000.0, &again, &err));
  CHECK(again.events.size() == 2 && again.events[0].kind == Event::Play && again.events[1].kind == Event::Stop);
  CHECK(!parseEventScript("0 play 60\n", 48000.0, &s, &err));
  const Script signal = standardSignal(true, 120.0, 48000.0);
  CHECK(signal.events.size() == 1 && signal.events[0].kind == Event::Play && signal.events[0].frame == 0);
}

static void testEventsAreOrderedByTime() {
  Script s;
  std::string err;
  CHECK(parseEventScript("2 off 60\n0 on 60 100\n", 48000.0, &s, &err));
  CHECK(s.events[0].kind == Event::On && s.events[1].kind == Event::Off);
}

static void testRejectsBadLinesWithTheLineNumber() {
  const char* bad[] = {"0 on 60\n", "0 on 60 100 7\n", "x on 60 100\n", "0 jump 60\n", "-1 on 60 100\n",
                       "0 on 128 100\n", "0 on 60 0\n", "0 on 60 128\n", "until\n", "0 off\n"};
  for (const char* text : bad) {
    Script s;
    std::string err;
    CHECK(!parseEventScript(std::string("# ok\n") + text, 48000.0, &s, &err));
    CHECK(err.rfind("line 2:", 0) == 0);
  }
}

static void testStandardSignalWithoutPatternIsTheChord() {
  const Script s = standardSignal(false, 120.0, 48000.0);
  CHECK(s.events.size() == 6);
  const int notes[3] = {48, 52, 55};
  for (int i = 0; i < 3; ++i) {
    CHECK(s.events[i].kind == Event::On && s.events[i].frame == 0 && s.events[i].note == notes[i] && s.events[i].velocity == 100);
    CHECK(s.events[3 + i].kind == Event::Off && s.events[3 + i].frame == 96000 && s.events[3 + i].note == notes[i]);
  }
}

static void testStandardSignalWithPatternRunsFourBarsAtTheTempo() {
  const Script s = standardSignal(true, 120.0, 48000.0);
  CHECK(s.events.size() == 1 && s.events[0].kind == Event::Play);  // no keys held: Play, and the Pattern plays its stored chord
  CHECK(s.untilFrame == 8 * 48000);        // 4 bars of 4 beats at 120 BPM = 8 s
  CHECK(standardSignal(true, 60.0, 48000.0).untilFrame == 16 * 48000);
}

static void testScriptRoundTripsThroughItsText() {
  const Script a = standardSignal(false, 120.0, 44100.0);
  Script b;
  std::string err;
  CHECK(parseEventScript(formatEventScript(a), 44100.0, &b, &err));
  CHECK(b.events.size() == a.events.size() && b.untilFrame == a.untilFrame);
  CHECK(b.blockFrames == kRenderBlock);
  CHECK(formatEventScript(a).find("block 128\n") != std::string::npos);
  for (size_t i = 0; i < a.events.size(); ++i)
    CHECK(a.events[i].frame == b.events[i].frame && a.events[i].kind == b.events[i].kind && a.events[i].note == b.events[i].note);
  Script c;
  CHECK(parseEventScript("block 64\n0 on 60 100\n", 48000.0, &c, &err) && c.blockFrames == 64);
  CHECK(!parseEventScript("block 129\n", 48000.0, &c, &err));
  CHECK(!parseEventScript("block 0\n", 48000.0, &c, &err));
}

int main() {
  testParsesNotesInSecondsAndFrames();
  testTransportEventsAndTheStandardSignalOfAPattern();
  testEventsAreOrderedByTime();
  testRejectsBadLinesWithTheLineNumber();
  testStandardSignalWithoutPatternIsTheChord();
  testStandardSignalWithPatternRunsFourBarsAtTheTempo();
  testScriptRoundTripsThroughItsText();
  return finish();
}
