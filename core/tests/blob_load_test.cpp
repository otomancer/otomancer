// Loading a Patch blob of an older schemaVersion (docs/adr/0003: the binary layout is append-only, an older blob is
// shorter). A schema bump is simulated with a size table that has one more version than the layout history of today.
#include <cstdint>
#include <cstring>

#include "blob_load.h"
#include "check.h"
#include "patch_schema.h"

using namespace llmsynth;
using namespace llmsynth::schema;

// "Version 1" of a pretend schema ends right before the first step's velocity: velocity, gate and probability (and
// every later field) were appended by "version 2".
static constexpr int kOldSize = static_cast<int>(offsetof(PatchBlob, pattern) + offsetof(Pattern, steps) + offsetof(PatternStep, velocity));
static constexpr int kSizes[2] = {kOldSize, kPatchBlobSize};
static constexpr int32_t kNewVersion = 2;

static void testAnOlderBlobGetsTheDefaultsForTheAppendedFields() {
  PatchBlob full;
  setDefaults(full);
  full.tempo = 77.0f;
  full.engine.filter_cutoff = 1234.0f;
  full.pattern.stepCount = 3;
  full.pattern.steps[0].offset = 7;
  full.pattern.steps[0].velocity = 5.0f;  // beyond the old blob: not read
  unsigned char old[kPatchBlobSize];
  std::memcpy(old, &full, sizeof(full));
  const int32_t oldVersion = 1;
  std::memcpy(old, &oldVersion, sizeof(oldVersion));

  PatchBlob out;
  std::memset(&out, 0xAB, sizeof(out));
  CHECK(expandBlob(old, kOldSize, kSizes, 2, out));
  CHECK(out.schemaVersion == kNewVersion);
  CHECK(out.tempo == 77.0f);
  CHECK(out.engine.filter_cutoff == 1234.0f);
  CHECK(out.pattern.stepCount == 3);
  CHECK(out.pattern.steps[0].offset == 7);
  CHECK(out.pattern.steps[0].velocity == 100.0f);  // the schema default, not the 5.0 and not zero
  CHECK(out.pattern.steps[0].gate == 50.0f);
}

static void testTheCurrentVersionNeedsTheFullSize() {
  PatchBlob p;
  setDefaults(p);
  p.schemaVersion = kNewVersion;
  PatchBlob out;
  CHECK(expandBlob(&p, kPatchBlobSize, kSizes, 2, out));
  CHECK(!expandBlob(&p, kPatchBlobSize - 4, kSizes, 2, out));  // shorter than its own version
  CHECK(!expandBlob(&p, kOldSize, kSizes, 2, out));
}

static void testAnOldBlobMustHaveItsVersionsSize() {
  PatchBlob p;
  setDefaults(p);
  p.schemaVersion = 1;
  PatchBlob out;
  CHECK(expandBlob(&p, kOldSize, kSizes, 2, out));
  CHECK(!expandBlob(&p, kOldSize + 4, kSizes, 2, out));
  CHECK(!expandBlob(&p, kOldSize - 4, kSizes, 2, out));
  CHECK(!expandBlob(&p, kPatchBlobSize, kSizes, 2, out));  // a longer blob than its version
}

static void testANewerOrUnknownVersionIsRejected() {
  PatchBlob p;
  setDefaults(p);
  PatchBlob out;
  p.schemaVersion = kNewVersion + 1;
  CHECK(!expandBlob(&p, kPatchBlobSize, kSizes, 2, out));
  p.schemaVersion = 0;
  CHECK(!expandBlob(&p, kPatchBlobSize, kSizes, 2, out));
  p.schemaVersion = -3;
  CHECK(!expandBlob(&p, kPatchBlobSize, kSizes, 2, out));
  CHECK(!expandBlob(&p, 2, kSizes, 2, out));  // too short to hold a schemaVersion
  CHECK(!expandBlob(&p, kPatchBlobSize + 4, kSizes, 2, out));
}

int main() {
  testAnOlderBlobGetsTheDefaultsForTheAppendedFields();
  testTheCurrentVersionNeedsTheFullSize();
  testAnOldBlobMustHaveItsVersionsSize();
  testANewerOrUnknownVersionIsRejected();
  return g_failures == 0 ? 0 : 1;
}
