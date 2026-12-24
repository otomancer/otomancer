// The Plugin's Library on disk (docs/adr/0004-plugin-library-on-disk.md): one JSON file per Library entry (and per Generation
// record) in a per-user folder, plain files that every instance, and every Plugin host, reads and writes. No window, no pipes:
// the UI bridge carries the page's requests here.
#pragma once
#include <cstdint>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

namespace otomancer {

// The per-user folder of the Plugin's own files (Library, settings, window size): empty where there is no home.
//   Linux:   $XDG_DATA_HOME/Otomancer, or ~/.local/share/Otomancer
//   macOS:   ~/Library/Application Support/Otomancer
//   Windows: %APPDATA%\Otomancer
std::filesystem::path userDataFolder();

// Renames `from` over `to`, as every file of the Plugin is written (aside, then renamed). On Windows a file another instance is reading at
// that moment (opened without the right to be deleted or replaced) refuses the rename for a few milliseconds: it is tried again for a
// little over a quarter of a second before the error is given. Elsewhere it is one try.
void renameReplacing(const std::filesystem::path& from, const std::filesystem::path& to, std::error_code& error);

// Writes a file the user asked to export (a Library backup, a Patch) into their downloads folder (`$XDG_DOWNLOAD_DIR` if set, else
// `~/Downloads`, else the home folder), under a name that is safe and does not exist yet; returns its path, or empty on failure.
// The Plugin's webview has no download of its own.
std::filesystem::path saveExport(std::string_view name, std::string_view text);

// How a LibraryFolder learns of another instance's changes. Native: the platform's watcher (inotify on Linux; on Windows a change
// notification of the folder, and a look at the files when it rings). Snapshots: a look at the files (names, sizes, times) at each
// question, with no watcher; it is what Windows does under the notification, and what the tests run on Linux too.
enum class Watching { Native, Snapshots };

class LibraryFolder {
 public:
  // `root` is the Library folder itself (`<userDataFolder>/Library`); it and the stores' folders are created here, and watched.
  explicit LibraryFolder(std::filesystem::path root, Watching how = Watching::Native);
  ~LibraryFolder();
  LibraryFolder(const LibraryFolder&) = delete;
  LibraryFolder& operator=(const LibraryFolder&) = delete;

  static std::filesystem::path defaultRoot() { return userDataFolder() / "Library"; }
  const std::filesystem::path& root() const { return root_; }

  // The stores are "entries" and "generations": a folder each, `<id>.json` inside (the id percent-encoded where it is not
  // plain). An unknown store, an empty id, or an id too long for a file name is refused.
  struct Stored {
    std::vector<std::string> items;    // each file's JSON text, as written; only objects
    std::vector<std::string> damaged;  // names of the files that are not JSON objects: reported by the caller, skipped here
    bool ok = true;                    // false when the folder could not be read
  };
  Stored getAll(std::string_view store);
  bool put(std::string_view store, std::string_view id, std::string_view json);
  bool remove(std::string_view store, std::string_view id);  // a missing file is fine
  bool clear(std::string_view store);

  // The Factory Patches the user marked as favourites (a JSON array of ids): `favourites.json`. false where there is none, or it is not JSON.
  bool readFavourites(std::string& json);
  bool writeFavourites(std::string_view json);

  // True once if another instance or process changed the folder since the last call; this holder's own writes never count.
  // Linux watches the folder (inotify), Windows does through a change notification; macOS (no Plugin window yet) looks at the files a few times a second.
  bool changedByOthers();

  struct Looks;  // opaque

 private:
  bool ensure(std::string_view store);
  bool writeFile(const std::filesystem::path& file, std::string_view json);
  void expect(const std::filesystem::path& file);    // this holder is about to change `file`: its notification is not another's
  void unexpect(const std::filesystem::path& file);  // ... and the change did not happen
  void settled(const std::filesystem::path& file, int64_t time, uint64_t size);  // ... and it did: where files are looked at, the known state
  void forgotten(const std::filesystem::path& file);                              // ... a file this holder removed
  std::filesystem::path root_;
  struct Watch;
  Watch* watch_ = nullptr;  // inotify (Linux, Native)
  Looks* looks_ = nullptr;  // looking at the files (Snapshots, and Windows)
};

}  // namespace otomancer
