// A change another instance (or another Plugin host) makes to the Library folder reaches the window: on every platform, with two
// LibraryFolder objects on one folder standing for two instances. Native is what runs in the Plugin (inotify on Linux, a change
// notification on Windows); Snapshots is the way that is used where there is no watcher (and on Windows, to find what changed), run
// here on Linux too.
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>

#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <process.h>
#define getpid _getpid
#else
#include <unistd.h>
#endif

#include "check.h"
#include "library_folder.h"

namespace fs = std::filesystem;
using otomancer::LibraryFolder;
using otomancer::Watching;

namespace {
fs::path freshRoot(const char* name) {
  const fs::path root = fs::temp_directory_path() / ("otomancer_library_watch_test_" + std::to_string(getpid())) / name;
  std::error_code ec;
  fs::remove_all(root, ec);
  return root;
}
std::string entry(const char* id, const char* name) { return std::string("{\"id\":\"") + id + "\",\"label\":{\"name\":\"" + name + "\"}}"; }
// What another process would see changed: waits a little for the system's notification.
bool changedSoon(LibraryFolder& f) {
  for (int i = 0; i < 300; ++i) {
    if (f.changedByOthers()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return false;
}
bool quiet(LibraryFolder& f) {
  std::this_thread::sleep_for(std::chrono::milliseconds(150));
  return !f.changedByOthers();
}
void settle() { std::this_thread::sleep_for(std::chrono::milliseconds(60)); }  // past the file system's timestamp grain
}  // namespace

static void testAnotherInstancesSaveAndRemoveReach(Watching how, const char* name) {
  const fs::path root = freshRoot(name);
  LibraryFolder a(root, how), b(root, how);
  CHECK(quiet(a) && quiet(b));  // nothing happened
  CHECK(a.put("entries", "0d6f", entry("0d6f", "Dust")));
  CHECK(changedSoon(b));        // b sees what a saved ...
  CHECK(quiet(a));              // ... and a does not see its own save
  CHECK(quiet(b));              // told once
  settle();
  CHECK(b.put("entries", "0d6f", entry("0d6f", "Renamed, longer")));
  CHECK(changedSoon(a) && quiet(b));
  settle();
  CHECK(a.remove("entries", "0d6f"));
  CHECK(changedSoon(b) && quiet(a));
  CHECK(b.getAll("entries").items.empty());
}

static void testGenerationRecordsFavouritesAndClearingReach(Watching how, const char* name) {
  const fs::path root = freshRoot(name);
  LibraryFolder a(root, how), b(root, how);
  CHECK(a.put("generations", "g1", "{\"id\":\"g1\"}"));
  CHECK(changedSoon(b));
  CHECK(a.put("entries", "e1", entry("e1", "One")) && a.put("entries", "e2", entry("e2", "Two")));
  CHECK(changedSoon(b) && quiet(a));
  settle();
  CHECK(a.writeFavourites("[\"warm-pad\"]"));
  CHECK(changedSoon(b) && quiet(a));
  CHECK(a.clear("entries"));
  CHECK(changedSoon(b) && quiet(a));
  CHECK(b.getAll("entries").items.empty());
}

static void testAFileCopiedInByHandAndATemporaryFile(Watching how, const char* name) {
  const fs::path root = freshRoot(name);
  LibraryFolder a(root, how);
  settle();
  {
    std::ofstream out(root / "entries" / ".scratch.tmp", std::ios::binary);  // a writer's temporary file: not a Library file
    out << "{}";
  }
  CHECK(quiet(a));
  {
    std::ofstream out(root / "entries" / "by-hand.json", std::ios::binary);
    out << entry("by-hand", "Copied in");
  }
  CHECK(changedSoon(a));
  CHECK(a.getAll("entries").items.size() == 1);
}

#if defined(_WIN32)
// A file another instance is reading (opened as an ifstream does, without the right to be deleted) refuses the rename over it for a
// moment: that is waited out. An error that waiting does not mend (the source is not there) is given at once.
static void testARenameWaitsOutAFileInUseAndGivesAnyOtherErrorAtOnce() {
  const fs::path dir = freshRoot("rename");
  fs::create_directories(dir);
  { std::ofstream(dir / "target.json") << "old"; }
  { std::ofstream(dir / "aside.tmp") << "new, longer"; }
  HANDLE reading = CreateFileW((dir / "target.json").c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  CHECK(reading != INVALID_HANDLE_VALUE);
  std::thread closer([&] {
    std::this_thread::sleep_for(std::chrono::milliseconds(100));
    CloseHandle(reading);
  });
  std::error_code error;
  otomancer::renameReplacing(dir / "aside.tmp", dir / "target.json", error);
  closer.join();
  CHECK(!error);
  std::ifstream in(dir / "target.json");
  std::string text((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
  CHECK(text == "new, longer");
  const auto start = std::chrono::steady_clock::now();
  otomancer::renameReplacing(dir / "missing.tmp", dir / "target.json", error);
  CHECK(error);
  CHECK(std::chrono::steady_clock::now() - start < std::chrono::milliseconds(150));
}
#endif

int main() {
#if defined(_WIN32)
  testARenameWaitsOutAFileInUseAndGivesAnyOtherErrorAtOnce();
#endif
  testAnotherInstancesSaveAndRemoveReach(Watching::Snapshots, "snap1");
  testGenerationRecordsFavouritesAndClearingReach(Watching::Snapshots, "snap2");
  testAFileCopiedInByHandAndATemporaryFile(Watching::Snapshots, "snap3");
  testAnotherInstancesSaveAndRemoveReach(Watching::Native, "native1");
  testGenerationRecordsFavouritesAndClearingReach(Watching::Native, "native2");
  testAFileCopiedInByHandAndATemporaryFile(Watching::Native, "native3");
  std::error_code ec;
  fs::remove_all(fs::temp_directory_path() / ("otomancer_library_watch_test_" + std::to_string(getpid())), ec);
  if (g_failures != 0) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ok");
  return 0;
}
