// The Factory Patches as Plugin presets: saved states (docs/plugin-state.md) generated at build time from content/factory by
// scripts/gen-plugin-presets.ts into factory_presets.cpp, never edited by hand (docs/plugin-presets.md).
#pragma once
#include <cstddef>

namespace otomancer {

struct FactoryPreset {
  const char* name;     // the Patch's name, in English
  const char* loadKey;  // the Factory Patch's id ("factory:glacier-pad"): permanent, the key the host hands back to load it
  const unsigned char* state;
  size_t size;
};

// All the presets, in the order of the factory files. The array lives as long as the module.
const FactoryPreset* factoryPresets(size_t* count);

}  // namespace otomancer
