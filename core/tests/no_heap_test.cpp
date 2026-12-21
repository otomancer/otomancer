// The core does not touch the heap after llm_init: every global operator new/delete variant is counted here,
// and the whole C ABI is exercised between two snapshots. (malloc is not used either: the core is plain
// static storage; this test guards against std containers, `new` and friends creeping in.)
#include <cstdlib>
#include <cstring>
#include <new>

#include "check.h"
#include "otomancer.h"
#include "patch_schema.h"

static long g_allocations = 0;

void* operator new(std::size_t n) {
  ++g_allocations;
  if (void* p = std::malloc(n ? n : 1)) return p;
  std::abort();
}
void* operator new[](std::size_t n) { return operator new(n); }
void* operator new(std::size_t n, std::align_val_t) { return operator new(n); }
void* operator new[](std::size_t n, std::align_val_t) { return operator new(n); }
void* operator new(std::size_t n, const std::nothrow_t&) noexcept { ++g_allocations; return std::malloc(n ? n : 1); }
void* operator new[](std::size_t n, const std::nothrow_t&) noexcept { ++g_allocations; return std::malloc(n ? n : 1); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }
void operator delete(void* p, std::align_val_t) noexcept { std::free(p); }
void operator delete[](void* p, std::align_val_t) noexcept { std::free(p); }

int main() {
  // The counter itself works: this allocation must be seen.
  const long start = g_allocations;
  int* probe = new int(1);
  CHECK(g_allocations == start + 1);
  delete probe;

  llm_init(48000.0f);
  const long afterInit = g_allocations;

  static float l[128], r[128];
  llmsynth::schema::PatchBlob blob;
  llmsynth::schema::setDefaults(blob);
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch(0) == 0);
  for (int n = 0; n < 40; ++n) llm_note_on(30 + n, 100);  // beyond the voice cap: stealing included
  for (int id = -2; id < llmsynth::schema::kParamCount + 2; ++id) llm_set_param(id, 0.5f);
  for (int b = 0; b < 200; ++b) llm_process(l, r, 128);
  for (int n = 0; n < 40; ++n) llm_note_off(30 + n);
  llm_all_notes_off();
  for (int b = 0; b < 200; ++b) llm_process(l, r, 128);
  llm_init(44100.0f);  // re-initialising reuses the same storage

  // The largest tables belong to the highest sample rate: the whole API at 192 kHz, with every effect on.
  llm_init(192000.0f);
  std::memcpy(llm_patch_buffer(0), &blob, sizeof(blob));
  CHECK(llm_load_patch(0) == 0);
  for (int n = 0; n < 40; ++n) llm_note_on(30 + n, 100);
  for (int b = 0; b < 200; ++b) llm_process(l, r, 128);
  llm_all_notes_off();
  for (int b = 0; b < 200; ++b) llm_process(l, r, 128);

  CHECK(g_allocations == afterInit);
  return finish();
}
