// The Plugin's diagnostic log of the window (docs/plugin-window.md, Diagnostic log): one line per event of the host's calls and the window's
// life, so that a window that does not appear on a machine with no console can be followed from the file. Windows only by default:
// `%APPDATA%\Otomancer\Logs\ui.log`; elsewhere there is no file unless a test names one.
//
// It never fails the Plugin (nothing here throws, and a file that cannot be written is skipped), stays under `kUiLogMaxBytes`, and is for
// events only: never a page message, a key or a prompt (callers pass lengths and states, not contents).
#pragma once
#include <cstddef>
#include <filesystem>

#if defined(__GNUC__)
#define OTOMANCER_PRINTF_LIKE(f, a) __attribute__((format(printf, f, a)))
#else
#define OTOMANCER_PRINTF_LIKE(f, a)
#endif

namespace otomancer {

inline constexpr size_t kUiLogMaxBytes = 1u << 20;  // above this the file is started again

// One line: `<UTC time> pid=<process id> exe=<executable name> tid=<thread id> <message>`. printf-style; a line break in the message is a space.
void uiLog(const char* format, ...) noexcept OTOMANCER_PRINTF_LIKE(1, 2);

// The file in use: the platform's (Windows: `<per-user folder>\Logs\ui.log`; elsewhere none, so empty) unless one was named.
std::filesystem::path uiLogFile();
// Names the file (the tests'); an empty path goes back to the platform's.
void uiLogUseFile(const std::filesystem::path& file);

}  // namespace otomancer
