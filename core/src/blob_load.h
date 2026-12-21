// Completes a Patch blob of an older schemaVersion (docs/adr/0003: the binary layout is append-only across versions,
// so an older blob is a prefix of the current one). Plain C++20, no allocation.
#pragma once
#include <cstdint>
#include <cstring>

#include "patch_schema.h"

namespace llmsynth {

// Reads `bytes` bytes at `src` as a blob of the schemaVersion it announces, and writes the current PatchBlob to `out`:
// the fields it has, and the schema defaults for the fields appended since. `sizes[v - 1]` is the size of the blob of
// schemaVersion v, for v = 1..sizeCount (sizeCount is the current schemaVersion). Returns false, leaving `out` alone,
// for a blob that is longer than its version, shorter than its version, or from a version that is 0, negative or newer.
inline bool expandBlob(const void* src, int bytes, const int* sizes, int sizeCount, schema::PatchBlob& out) {
  if (bytes < static_cast<int>(sizeof(int32_t)) || bytes > static_cast<int>(sizeof(schema::PatchBlob))) return false;
  int32_t version;
  std::memcpy(&version, src, sizeof(version));
  if (version < 1 || version > sizeCount || bytes != sizes[version - 1]) return false;
  schema::PatchBlob blob;
  schema::setDefaults(blob);
  std::memcpy(&blob, src, static_cast<size_t>(bytes));
  blob.schemaVersion = sizeCount;
  out = blob;
  return true;
}

}  // namespace llmsynth
