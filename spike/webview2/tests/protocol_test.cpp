// The one piece of logic in the spike worth a test: the lines the Plugin writes to the helper's stdin.
#include <cstdio>
#include <cstdlib>

#include "protocol.h"

static int failures = 0;
#define CHECK(c) do { if (!(c)) { std::fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #c); ++failures; } } while (0)

int main() {
  using namespace wv2spike;
  auto size = parseCommand("size 800 600");
  CHECK(size && size->kind == Command::Size && size->width == 800 && size->height == 600);
  CHECK(parseCommand("show")->kind == Command::Show);
  CHECK(parseCommand("hide")->kind == Command::Hide);
  CHECK(parseCommand("quit")->kind == Command::Quit);
  // The line ends are whatever the pipe gave: "\r\n" is as good as "\n".
  CHECK(parseCommand("size 10 20\r\n")->width == 10);
  CHECK(parseCommand("quit\n")->kind == Command::Quit);
  // Nonsense is refused, not guessed at.
  CHECK(!parseCommand(""));
  CHECK(!parseCommand("size"));
  CHECK(!parseCommand("size 800"));
  CHECK(!parseCommand("size a b"));
  CHECK(!parseCommand("size -5 20"));
  CHECK(!parseCommand("size 0 20"));
  CHECK(!parseCommand("size 100000 20"));
  CHECK(!parseCommand("dance"));
  CHECK(!parseCommand("size 800 600 1"));
  CHECK(formatSize(640, 480) == "size 640 480\n");
  CHECK(parseCommand(formatSize(1, 2))->height == 2);
  return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
