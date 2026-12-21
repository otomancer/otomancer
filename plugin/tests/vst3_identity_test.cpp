// The VST3 side of the identity (ADR 0006): the class UID clap-wrapper derives from the CLAP id is permanent, so it is
// pinned here as a literal. A clap-wrapper upgrade that changed the derivation would orphan every saved project; this test
// fails first. Linux only (it loads the .vst3 the way a host does); the other OSs follow with the CI work.
#include <dlfcn.h>

#include <cstdio>
#include <cstring>

#include "check.h"
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/vst/vsttypes.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"

// The 128-bit class UID that clap-wrapper derives from "app.otomancer.otomancer", as 32 hex digits.
static constexpr const char* kExpectedUid = "6F84A5CE3989591A9AB8D25A36C934A3";

int main(int argc, char** argv) {
  if (argc != 2) {
    std::fputs("usage: vst3_identity_test PATH/Otomancer.vst3/Contents/<arch>/Otomancer.so\n", stderr);
    return 2;
  }
  void* lib = dlopen(argv[1], RTLD_NOW | RTLD_LOCAL);
  if (!lib) {
    std::fprintf(stderr, "cannot load %s: %s\n", argv[1], dlerror());
    return 2;
  }
  using Entry = bool (*)(void*);
  using Exit = bool (*)();
  using GetFactory = Steinberg::IPluginFactory* (*)();
  auto entry = reinterpret_cast<Entry>(dlsym(lib, "ModuleEntry"));
  auto getFactory = reinterpret_cast<GetFactory>(dlsym(lib, "GetPluginFactory"));
  auto exit_ = reinterpret_cast<Exit>(dlsym(lib, "ModuleExit"));
  CHECK(getFactory != nullptr);
  if (!getFactory) return finish();
  if (entry) entry(lib);
  Steinberg::IPluginFactory* factory = getFactory();
  CHECK(factory != nullptr);
  if (factory) {
    Steinberg::PFactoryInfo info;
    CHECK(factory->getFactoryInfo(&info) == Steinberg::kResultOk);
    CHECK(std::strcmp(info.vendor, "Otomancer") == 0);
    CHECK(factory->countClasses() == 1);
    Steinberg::PClassInfo cls;
    CHECK(factory->getClassInfo(0, &cls) == Steinberg::kResultOk);
    CHECK(std::strcmp(cls.category, kVstAudioEffectClass) == 0);
    CHECK(std::strcmp(cls.name, "Otomancer") == 0);
    char uid[33];
    Steinberg::FUID(Steinberg::FUID::fromTUID(cls.cid)).toString(uid);
    std::printf("VST3 class UID: %s\n", uid);
    CHECK(std::strcmp(uid, kExpectedUid) == 0);
    factory->release();
  }
  if (exit_) exit_();
  dlclose(lib);
  return finish();
}
