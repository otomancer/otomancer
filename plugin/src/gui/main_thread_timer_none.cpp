// A platform with no timer of its own: a host with no timer support gets no window there.
#include "main_thread_timer.h"

namespace otomancer {
std::unique_ptr<MainThreadTimer> makeMainThreadTimer() { return nullptr; }
}  // namespace otomancer
