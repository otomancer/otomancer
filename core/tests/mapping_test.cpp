// Agreement of the C++ and TypeScript normalized <-> real-unit mappings.
// The fixture is written by the TS generator (schema/src/emit/mappingFixture.ts): per numeric Patch field and
// position, `id curve min max x real back`, where `real` and `back` come from the TS implementation.
// The first line, `lines <n>`, gives the number of data lines.
#include <cstdio>
#include <cstring>

#include "check.h"
#include "patch_schema.h"

using namespace llmsynth::schema;

static const ParamInfo* findField(const char* id) {
  for (const ParamInfo& p : kParams)
    if (std::strcmp(p.id, id) == 0) return &p;
  for (const ParamInfo& p : kExtraFields)
    if (std::strcmp(p.id, id) == 0) return &p;
  return nullptr;
}

static bool curveFromName(const char* name, Curve* out) {
  if (!std::strcmp(name, "lin")) *out = Curve::Lin;
  else if (!std::strcmp(name, "log")) *out = Curve::Log;
  else if (!std::strcmp(name, "log0")) *out = Curve::Log0;
  else if (!std::strcmp(name, "int")) *out = Curve::Int;
  else return false;
  return true;
}

int main(int argc, char** argv) {
  if (argc < 2) {
    std::fprintf(stderr, "usage: mapping_test <mapping-fixture.txt>\n");
    return EXIT_FAILURE;
  }
  std::FILE* f = std::fopen(argv[1], "r");
  if (!f) {
    std::fprintf(stderr, "cannot open %s\n", argv[1]);
    return EXIT_FAILURE;
  }
  int expectedLines = 0;
  CHECK(std::fscanf(f, "lines %d", &expectedLines) == 1);
  int lines = 0;
  int seen[4] = {0, 0, 0, 0};
  char id[64], curveName[16];
  float mn, mx, x, real, back;
  while (std::fscanf(f, "%63s %15s %f %f %f %f %f", id, curveName, &mn, &mx, &x, &real, &back) == 7) {
    ++lines;
    Curve curve;
    CHECK(curveFromName(curveName, &curve));
    if (!curveFromName(curveName, &curve)) continue;
    ++seen[static_cast<int>(curve)];

    // The header's own table must carry what the definition says.
    const ParamInfo* info = findField(id);
    CHECK(info != nullptr);
    if (info) {
      CHECK(info->curve == curve && info->min == mn && info->max == mx);
    }

    const float got = normalizedToReal(curve, mn, mx, x);
    const float gotBack = realToNormalized(curve, mn, mx, real);
    if (curve == Curve::Int) {
      CHECK(got == real);
    } else {
      CHECK_NEAR(got, real, 2e-5);
    }
    CHECK_NEAR(gotBack, back, 2e-5);
    if (g_failures > 20) break;
  }
  std::fclose(f);
  CHECK(expectedLines > 0);
  CHECK(lines == expectedLines);  // fails on a truncated fixture
  CHECK(seen[0] > 0 && seen[1] > 0 && seen[2] > 0 && seen[3] > 0);  // lin, log, log0 and int are all covered
  return finish();
}
