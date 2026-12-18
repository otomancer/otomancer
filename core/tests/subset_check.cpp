// Compile test for the core's language subset (ADR 0001, spec "Portability constraints").
// The generated header must compile here, and the build must really be in the subset: this file fails to
// compile if exceptions, RTTI or fast-math are on, or if the language level is below C++20.
#include "patch_schema.h"

#if __cplusplus < 202002L
#error "the core is C++20"
#endif
#ifdef __cpp_exceptions
#error "the core builds with -fno-exceptions"
#endif
#ifdef __cpp_rtti
#error "the core builds with -fno-rtti"
#endif
#ifdef __FAST_MATH__
#error "-ffast-math is forbidden on every target"
#endif

// No heap, no virtual dispatch in the generated data types: they are plain trivially copyable data.
#include <type_traits>
static_assert(std::is_trivially_copyable_v<llmsynth::schema::PatchBlob>);
static_assert(std::is_standard_layout_v<llmsynth::schema::PatchBlob>);
static_assert(!std::is_polymorphic_v<llmsynth::schema::PatchBlob>);

int main() { return 0; }
