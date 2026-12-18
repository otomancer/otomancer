// Minimal assertion helper for the native tests: no framework, no exceptions, no RTTI.
#pragma once
#include <cmath>
#include <cstdio>
#include <cstdlib>

inline int g_failures = 0;

#define CHECK(cond)                                                              \
  do {                                                                           \
    if (!(cond)) {                                                               \
      std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
      ++g_failures;                                                              \
    }                                                                            \
  } while (0)

#define CHECK_NEAR(actual, expected, relTol)                                     \
  do {                                                                           \
    const double a_ = (actual), e_ = (expected);                                 \
    if (!(std::fabs(a_ - e_) <= (relTol) * (std::fabs(e_) > 1.0 ? std::fabs(e_) : 1.0))) { \
      std::fprintf(stderr, "%s:%d: CHECK_NEAR failed: %s = %.9g, expected %.9g\n", \
                   __FILE__, __LINE__, #actual, a_, e_);                         \
      ++g_failures;                                                              \
    }                                                                            \
  } while (0)

// Absolute tolerance, for values in dB or LUFS where a relative tolerance would be far too loose.
#define CHECK_ABS(actual, expected, tol)                                         \
  do {                                                                           \
    const double a_ = (actual), e_ = (expected);                                 \
    if (!(std::fabs(a_ - e_) <= (tol))) {                                        \
      std::fprintf(stderr, "%s:%d: CHECK_ABS failed: %s = %.9g, expected %.9g +-%g\n", \
                   __FILE__, __LINE__, #actual, a_, e_, static_cast<double>(tol)); \
      ++g_failures;                                                              \
    }                                                                            \
  } while (0)

inline int finish() {
  if (g_failures) std::fprintf(stderr, "%d check(s) failed\n", g_failures);
  return g_failures ? EXIT_FAILURE : EXIT_SUCCESS;
}
