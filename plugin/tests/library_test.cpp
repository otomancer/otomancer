// The Plugin's Library on disk (docs/adr/0004-plugin-library-on-disk.md): plain files in a folder shared by every instance.
// Linux only, as the window is: the tests set the environment and fork.
#if !defined(__linux__)
int main() { return 0; }
#else
#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <thread>
#include <algorithm>

#include <sys/wait.h>
#include <unistd.h>

#include "check.h"
#include "library_folder.h"

namespace fs = std::filesystem;
using otomancer::LibraryFolder;

namespace {
fs::path freshRoot(const char* name) {
  const fs::path root = fs::temp_directory_path() / (std::string("otomancer_library_test_") + std::to_string(getpid())) / name;
  fs::remove_all(root);
  return root;
}
std::string slurp(const fs::path& file) {
  std::ifstream in(file);
  std::ostringstream text;
  text << in.rdbuf();
  return text.str();
}
// What another process would see changed: waits a little for the kernel's notification.
bool changedSoon(LibraryFolder& f) {
  for (int i = 0; i < 100; ++i) {
    if (f.changedByOthers()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return false;
}
bool quiet(LibraryFolder& f) {
  std::this_thread::sleep_for(std::chrono::milliseconds(100));
  return !f.changedByOthers();
}
}  // namespace

static void testAnEntryIsAPlainFileInTheStoresFolder() {
  const fs::path root = freshRoot("plain");
  LibraryFolder lib(root);
  CHECK(lib.getAll("entries").items.empty() && lib.getAll("entries").ok);
  CHECK(lib.put("entries", "0d6f-uuid", "{\"id\":\"0d6f-uuid\",\"label\":{\"name\":\"Dust\"}}"));
  CHECK(slurp(root / "entries" / "0d6f-uuid.json").find("\"Dust\"") != std::string::npos);
  const auto all = lib.getAll("entries");
  CHECK(all.items.size() == 1 && all.items[0].find("\"Dust\"") != std::string::npos);
  CHECK(lib.put("entries", "0d6f-uuid", "{\"id\":\"0d6f-uuid\",\"label\":{\"name\":\"Renamed\"}}"));  // a label edit replaces it
  const auto again = lib.getAll("entries");
  CHECK(again.items.size() == 1 && again.items[0].find("Renamed") != std::string::npos);
  CHECK(lib.getAll("generations").items.empty());  // another store, another folder
  CHECK(lib.remove("entries", "0d6f-uuid"));
  CHECK(lib.remove("entries", "0d6f-uuid"));  // already gone
  CHECK(lib.getAll("entries").items.empty());
}

static void testAnIdNeverLeavesTheFolderOrNamesAHiddenFile() {
  const fs::path root = freshRoot("ids");
  LibraryFolder lib(root);
  CHECK(lib.put("entries", "../../escape", "{\"id\":\"../../escape\"}"));
  CHECK(lib.put("entries", "a/b", "{\"id\":\"a/b\"}"));
  CHECK(lib.put("entries", ".hidden", "{\"id\":\".hidden\"}"));
  CHECK(lib.put("entries", "factory:odd", "{\"id\":\"factory:odd\"}"));
  CHECK(!lib.put("entries", "", "{}"));
  CHECK(!lib.put("entries", std::string(400, 'x'), "{}"));
  CHECK(!lib.put("elsewhere", "id", "{}"));
  CHECK(!lib.put("entries", "id", "not json"));
  CHECK(lib.getAll("entries").items.size() == 4);
  for (const auto& e : fs::directory_iterator(root / "entries")) CHECK(e.path().filename().string()[0] != '.');
  CHECK(!fs::exists(root.parent_path() / "escape.json") && !fs::exists(root / "escape.json"));
  CHECK(lib.remove("entries", "a/b"));
  CHECK(lib.getAll("entries").items.size() == 3);
}

static void testADamagedFileIsReportedAndSkipped() {
  const fs::path root = freshRoot("damaged");
  LibraryFolder lib(root);
  CHECK(lib.put("entries", "good", "{\"id\":\"good\"}"));
  fs::create_directories(root / "entries");
  std::ofstream(root / "entries" / "half.json") << "{\"id\":\"half\",";
  std::ofstream(root / "entries" / "empty.json") << "";
  std::ofstream(root / "entries" / "list.json") << "[1,2]";
  std::ofstream(root / "entries" / "notes.txt") << "not ours";
  const auto all = lib.getAll("entries");
  CHECK(all.ok && all.items.size() == 1);
  std::vector<std::string> damaged = all.damaged;
  std::sort(damaged.begin(), damaged.end());
  CHECK((damaged == std::vector<std::string>{"empty.json", "half.json", "list.json"}));
}

static void testClearEmptiesAStoreOnly() {
  const fs::path root = freshRoot("clear");
  LibraryFolder lib(root);
  lib.put("entries", "a", "{\"id\":\"a\"}");
  lib.put("generations", "g", "{\"id\":\"g\"}");
  CHECK(lib.clear("generations"));
  CHECK(lib.getAll("generations").items.empty() && lib.getAll("entries").items.size() == 1);
}

static void testFavouritesAreOneFile() {
  const fs::path root = freshRoot("fav");
  LibraryFolder lib(root);
  std::string json;
  CHECK(!lib.readFavourites(json));
  CHECK(lib.writeFavourites("[\"factory:init\"]"));
  CHECK(lib.readFavourites(json) && json == "[\"factory:init\"]");
  CHECK(!lib.writeFavourites("not json"));
}

static void testAnExportLandsInTheDownloadsFolderUnderASafeUniqueName() {
  const fs::path downloads = freshRoot("downloads");
  setenv("XDG_DOWNLOAD_DIR", downloads.c_str(), 1);
  const fs::path first = otomancer::saveExport("otomancer-library.json", "{\"a\":1}");
  CHECK(first == downloads / "otomancer-library.json" && slurp(first) == "{\"a\":1}");
  const fs::path second = otomancer::saveExport("otomancer-library.json", "{\"a\":2}");
  CHECK(second == downloads / "otomancer-library-2.json" && slurp(first) == "{\"a\":1}" && slurp(second) == "{\"a\":2}");  // never over an earlier file
  const fs::path sneaky = otomancer::saveExport("../../etc/passwd", "x");
  CHECK(sneaky.parent_path() == downloads && sneaky.filename().string()[0] != '.');
  const fs::path nameless = otomancer::saveExport("", "x");
  CHECK(nameless.parent_path() == downloads && nameless.extension() == ".json");
  unsetenv("XDG_DOWNLOAD_DIR");
}

static void testAnotherHolderOfTheFolderHearsOfAWriteButTheWriterDoesNot() {
  const fs::path root = freshRoot("share");
  LibraryFolder a(root), b(root);
  CHECK(quiet(a) && quiet(b));
  CHECK(a.put("entries", "one", "{\"id\":\"one\"}"));
  CHECK(changedSoon(b));
  CHECK(quiet(a));  // its own write
  CHECK(quiet(b));  // told once
  CHECK(b.put("entries", "one", "{\"id\":\"one\",\"v\":2}"));  // an overwrite
  CHECK(changedSoon(a) && quiet(b));
  CHECK(a.remove("entries", "one"));
  CHECK(changedSoon(b) && quiet(a));
  CHECK(a.remove("entries", "one"));  // nothing there: nothing happened
  CHECK(quiet(b) && quiet(a));
  CHECK(b.writeFavourites("[]"));
  CHECK(changedSoon(a) && quiet(b));
  CHECK(a.put("generations", "g", "{\"id\":\"g\"}"));
  CHECK(a.clear("generations"));
  CHECK(changedSoon(b) && quiet(a));
}

static void testAFileDroppedInByHandIsNoticed() {
  const fs::path root = freshRoot("hand");
  LibraryFolder a(root);
  CHECK(a.put("entries", "one", "{\"id\":\"one\"}"));
  CHECK(quiet(a));
  std::ofstream(root / "entries" / "dropped.json") << "{\"id\":\"dropped\"}";
  CHECK(changedSoon(a));
  CHECK(a.getAll("entries").items.size() == 2);
}

static void testAnotherProcessIsHeardAsWellAsAnotherInstance() {
  const fs::path root = freshRoot("process");
  LibraryFolder a(root);
  CHECK(a.put("entries", "mine", "{\"id\":\"mine\"}"));
  CHECK(quiet(a));
  const pid_t child = fork();
  if (child == 0) {  // a second DAW
    LibraryFolder other(root);
    const bool saved = other.put("entries", "theirs", "{\"id\":\"theirs\"}");
    _exit(saved ? 0 : 1);
  }
  int status = 0;
  waitpid(child, &status, 0);
  CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0);
  CHECK(changedSoon(a));
  CHECK(a.getAll("entries").items.size() == 2);
}

int main() {
  testAnEntryIsAPlainFileInTheStoresFolder();
  testAnIdNeverLeavesTheFolderOrNamesAHiddenFile();
  testADamagedFileIsReportedAndSkipped();
  testClearEmptiesAStoreOnly();
  testFavouritesAreOneFile();
  testAnExportLandsInTheDownloadsFolderUnderASafeUniqueName();
  testAnotherHolderOfTheFolderHearsOfAWriteButTheWriterDoesNot();
  testAFileDroppedInByHandIsNoticed();
  testAnotherProcessIsHeardAsWellAsAnotherInstance();
  fs::remove_all(fs::temp_directory_path() / (std::string("otomancer_library_test_") + std::to_string(getpid())));
  if (g_failures == 0) std::puts("library_test: ok");
  return g_failures == 0 ? 0 : 1;
}
#endif
