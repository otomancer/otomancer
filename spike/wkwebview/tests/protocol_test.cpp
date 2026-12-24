// The pure logic of the spike, tested on any OS: the lines the plugin writes to the helper's stdin, and where the log file is.
#include <cstdio>
#include <cstdlib>

#include "protocol.h"

static int failures = 0;
#define CHECK(c) do { if (!(c)) { std::fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); ++failures; } } while (0)

int main() {
  using namespace wkspike;
  // frame: the host view's rectangle in screen points, the host window's number and level. Coordinates may be negative (a second
  // display to the left of or below the main one).
  auto f = parseCommand("frame 100 200 800 600 4711 3");
  CHECK(f && f->kind == Command::Frame && f->x == 100 && f->y == 200 && f->width == 800 && f->height == 600 && f->window == 4711 && f->level == 3);
  auto neg = parseCommand("frame -1920 -300 640 480 0 0\r\n");
  CHECK(neg && neg->x == -1920 && neg->y == -300 && neg->width == 640 && neg->window == 0);
  CHECK(parseCommand("show")->kind == Command::Show);
  CHECK(parseCommand("hide")->kind == Command::Hide);
  CHECK(parseCommand("quit\n")->kind == Command::Quit);
  // Nonsense is refused, not guessed at.
  CHECK(!parseCommand(""));
  CHECK(!parseCommand("frame"));
  CHECK(!parseCommand("frame 1 2 3 4"));
  CHECK(!parseCommand("frame 1 2 3 4 5"));
  CHECK(!parseCommand("frame 1 2 3 4 5 6 7"));
  CHECK(!parseCommand("frame a b c d e f"));
  CHECK(!parseCommand("frame 1 2 0 4 5 6"));
  CHECK(!parseCommand("frame 1 2 3 -4 5 6"));
  CHECK(!parseCommand("frame 1 2 100000 4 5 6"));
  CHECK(!parseCommand("frame 99999999 2 3 4 5 6"));
  CHECK(!parseCommand("dance"));
  CHECK(!parseCommand("size 800 600"));
  // What the plugin writes is what the helper reads.
  auto round = parseCommand(formatFrame(-5, 7, 320, 240, 12, 8));
  CHECK(round && round->x == -5 && round->y == 7 && round->width == 320 && round->height == 240 && round->window == 12 && round->level == 8);
  CHECK(formatFrame(1, 2, 3, 4, 5, 6) == "frame 1 2 3 4 5 6\n");

  // The log: one file, in the user's Library/Logs (not Desktop, Documents or Downloads: Sequoia asks before a host may write there).
  CHECK(logPath("/Users/anna") == "/Users/anna/Library/Logs/Otomancer/wkspike.log");
  CHECK(logPath("/Users/anna/") == "/Users/anna/Library/Logs/Otomancer/wkspike.log");
  CHECK(logDirectory("/Users/anna") == "/Users/anna/Library/Logs/Otomancer");
  // A line of the log is one line: what the page sends cannot start another, nor be unbounded.
  CHECK(cleanLogText("a\nb\r\nc") == "a b  c");
  CHECK(cleanLogText(std::string(2000, 'x')).size() == kMaxLogText);
  return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
