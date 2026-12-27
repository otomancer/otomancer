// The Plugin's diagnostic log of the window (docs/plugin-window.md, Diagnostic log): one line per event of the host's calls and the window's
// life, so that a window that does not appear on a machine with no console can be followed from the file. Windows only by default:
// `%APPDATA%\Otomancer\Logs\ui.log`; on macOS `~/Library/Logs/Otomancer/ui.log`; on Linux no file. `$OTOMANCER_LOG_DIR` (an absolute folder) names the
// folder where it is not Windows. The macOS window's helper process links this same file and writes the same log: one mechanism, one file.
//
// It never fails the Plugin (nothing here throws, and a file that cannot be written is skipped), stays under `kUiLogMaxBytes`, and is for
// events only: never a page message, a key or a prompt (callers pass lengths and states, not contents).
#pragma once
#include <cstddef>
#include <filesystem>
#include <string>
#include <string_view>

#if defined(__GNUC__)
#define OTOMANCER_PRINTF_LIKE(f, a) __attribute__((format(printf, f, a)))
#else
#define OTOMANCER_PRINTF_LIKE(f, a)
#endif

namespace otomancer {

inline constexpr size_t kUiLogMaxBytes = 1u << 20;  // above this `ui.log` becomes `ui.1.log` (the one before is dropped) and a new `ui.log` starts

inline constexpr size_t kUiErrorMaxBytes = 64u << 10;

// One line: `<UTC time> pid=<process id> exe=<executable name> tid=<thread id> <message>`. printf-style; a line break in the message is a space.
void uiLog(const char* format, ...) noexcept OTOMANCER_PRINTF_LIKE(1, 2);

// One line from a part of the window ("plugin" or "helper": the two processes of the macOS window): `<part> <text>`, the same rules as `uiLog`.
void uiLogText(const char* part, const std::string& text) noexcept;

// Where the helper's standard error goes (a crash report, a dyld message): `ui-helper.err` beside the log, emptied when it passes
// `kUiErrorMaxBytes`. Empty when there is no log folder or it cannot be written to: the helper then starts anyway, its error output going nowhere.
std::string uiHelperErrorFile();

// The same, for a line a loop may write (a drag of the window's edge calls `set_size` dozens of times a second): the first line of a `key` in a
// second is written, the others are counted, and the next line says how many there were. `key` is a literal.
void uiLogLimited(const char* key, const char* format, ...) noexcept OTOMANCER_PRINTF_LIKE(2, 3);

// The same, for a call that any thread may make, the audio thread included (the host's `get_extension` is thread-safe in CLAP): it opens no
// file and takes no lock. The line (up to 240 bytes, at most 64 waiting) is kept in memory with its time and thread and written in order by
// the next `uiLog`; when the space is full the line is dropped.
void uiLogFromAnyThread(const char* format, ...) noexcept OTOMANCER_PRINTF_LIKE(1, 2);

// What a log may say of an address the page or the host chose: `scheme://host/` for an address that has a host, only `scheme:` for one that has
// none (data:, mailto:, blob:, javascript: carry content), and `(no scheme)` for text that is not an address. Never a path, a query or content.
std::string uiLogOrigin(const std::string& uri);
// `text` cut to at most `maxBytes` on a character boundary (UTF-8), with "..." where it was cut.
std::string uiLogShorten(std::string_view text, size_t maxBytes);

// The file in use: the platform's (Windows: `<per-user folder>\Logs\ui.log`; elsewhere none, so empty) unless one was named.
std::filesystem::path uiLogFile();
// Names the file (the tests'); an empty path goes back to the platform's.
void uiLogUseFile(const std::filesystem::path& file);

}  // namespace otomancer
