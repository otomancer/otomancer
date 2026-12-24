#include "library_folder.h"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <exception>
#include <vector>
#include <cerrno>
#include <cstdlib>
#include <fstream>
#include <map>
#include <set>
#include <sstream>
#include <system_error>

#include "choc/text/choc_JSON.h"

#if defined(__linux__)
#include <sys/inotify.h>
#include <unistd.h>

#include <cerrno>
#endif
#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <process.h>
#include <windows.h>
#else
#include <fcntl.h>
#include <unistd.h>
#endif

namespace otomancer {

namespace fs = std::filesystem;

#if defined(_WIN32)
namespace {
// A variable of the process as a path, read as UTF-16: a user name with letters outside the ANSI code page is a path the narrow getenv cannot hold.
fs::path wideEnvironmentPath(const wchar_t* name) {
  std::wstring value(512, L'\0');
  DWORD n = GetEnvironmentVariableW(name, value.data(), static_cast<DWORD>(value.size()));
  if (n >= value.size()) {
    value.resize(n);
    n = GetEnvironmentVariableW(name, value.data(), static_cast<DWORD>(value.size()));
  }
  if (n == 0 || n >= value.size()) return {};
  value.resize(n);
  return fs::path(value);
}
}  // namespace
#endif

fs::path userDataFolder() {
#if defined(_WIN32)
  const fs::path appData = wideEnvironmentPath(L"APPDATA");
  return appData.empty() ? fs::path() : appData / "Otomancer";
#elif defined(__APPLE__)
  const char* home = std::getenv("HOME");
  return home && home[0] == '/' ? fs::path(home) / "Library" / "Application Support" / "Otomancer" : fs::path();
#else
  const char* data = std::getenv("XDG_DATA_HOME");
  if (data && data[0] == '/') return fs::path(data) / "Otomancer";
  const char* home = std::getenv("HOME");
  return home && home[0] == '/' ? fs::path(home) / ".local" / "share" / "Otomancer" : fs::path();
#endif
}

namespace {
constexpr size_t kLongestName = 200;  // a file name is at most 255 bytes; leave room for the extension and temporary names

bool knownStore(std::string_view store) { return store == "entries" || store == "generations"; }

// An id as a file name: letters, digits, `-`, `_` and an inner `.` stay; everything else, and a leading dot, is %XX.
// So an id from an imported file can never name a path outside the folder or a hidden file.
std::string fileName(std::string_view id) {
  static const char* kHex = "0123456789ABCDEF";
  std::string name;
  for (size_t i = 0; i < id.size(); ++i) {
    const unsigned char c = static_cast<unsigned char>(id[i]);
    const bool plain = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || (c == '.' && i > 0);
    if (plain) {
      name += static_cast<char>(c);
    } else {
      name += '%';
      name += kHex[c >> 4];
      name += kHex[c & 15];
    }
  }
  return name;
}

bool isLibraryFile(const fs::path& file) {
  const std::string name = file.filename().string();
  return !name.empty() && name[0] != '.' && file.extension() == ".json";
}

enum class Shape { Object, Array };
bool isJson(std::string_view text, Shape shape) {
  try {
    const auto v = choc::json::parse(text);
    return shape == Shape::Object ? v.isObject() : v.isArray();
  } catch (const std::exception&) {
    return false;
  }
}
}  // namespace

void renameReplacing(const fs::path& from, const fs::path& to, std::error_code& error) {
  fs::rename(from, to, error);
#if defined(_WIN32)
  // Only a file in use is waited for (access denied, sharing or lock violation); a missing folder or a full disk is given at once.
  auto inUse = [](const std::error_code& e) {
    return e.category() == std::system_category() && (e.value() == ERROR_ACCESS_DENIED || e.value() == ERROR_SHARING_VIOLATION || e.value() == ERROR_LOCK_VIOLATION);
  };
  for (int attempt = 0; error && inUse(error) && attempt < 25; ++attempt) {
    Sleep(10);
    fs::rename(from, to, error);
  }
#endif
}

fs::path saveExport(std::string_view name, std::string_view text) {
  fs::path folder;
  if (const char* set = std::getenv("XDG_DOWNLOAD_DIR"); set && set[0] == '/') folder = set;
  else if (const char* home = std::getenv("HOME"); home && home[0] == '/') {
    folder = fs::path(home) / "Downloads";
    std::error_code error;
    if (!fs::is_directory(folder, error)) folder = home;
  } else {
#if defined(_WIN32)
    if (const fs::path profile = wideEnvironmentPath(L"USERPROFILE"); !profile.empty()) folder = profile / "Downloads";
#endif
  }
  if (folder.empty()) return {};
  // Only letters, digits and `-_.` of the name's last part; a leading dot never.
  std::string base(name.substr(name.find_last_of("/\\") == std::string_view::npos ? 0 : name.find_last_of("/\\") + 1));
  for (char& c : base)
    if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.')) c = '-';
  while (!base.empty() && base[0] == '.') base.erase(0, 1);
  if (base.empty()) base = "export.json";
  if (base.size() > kLongestName) base.resize(kLongestName);
  const fs::path stem = fs::path(base).stem(), extension = fs::path(base).extension();
  std::error_code error;
  fs::create_directories(folder, error);
  for (int n = 1; n < 1000; ++n) {
    const fs::path file = folder / (n == 1 ? base : stem.string() + "-" + std::to_string(n) + extension.string());
#if defined(_WIN32)
    if (fs::exists(file, error)) continue;
    std::ofstream out(file, std::ios::binary | std::ios::trunc);
    out.write(text.data(), static_cast<std::streamsize>(text.size()));
    if (out.flush()) return file;
    return {};
#else
    // Created exclusively: a file that appeared meanwhile is never overwritten.
    const int fd = open(file.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0644);
    if (fd < 0) {
      if (errno == EEXIST) continue;
      return {};
    }
    size_t done = 0;
    while (done < text.size()) {
      const ssize_t n2 = write(fd, text.data() + done, text.size() - done);
      if (n2 <= 0 && errno != EINTR) break;
      if (n2 > 0) done += static_cast<size_t>(n2);
    }
    close(fd);
    if (done == text.size()) return file;
    fs::remove(file, error);
    return {};
#endif
  }
  return {};
}

#if defined(__linux__)
struct LibraryFolder::Watch {
  int fd = -1;
  std::map<int, fs::path> folders;      // watch descriptor to the folder it watches
  std::multiset<std::string> expected;  // this holder's own writes whose notifications have yet to arrive
};
#else
struct LibraryFolder::Watch {};
#endif

// Where there is no inotify: the files of the Library as a look found them. A file this holder writes or removes is entered here at
// once, so that the next look finds only what another did.
struct LibraryFolder::Looks {
  struct File {
    int64_t time = 0;
    uint64_t size = 0;
    bool operator==(const File& o) const { return time == o.time && size == o.size; }
  };
  using Files = std::map<std::string, File>;
  Files known;
  bool throttled = false;  // no notification to ask: look at most a few times a second
  std::chrono::steady_clock::time_point last;
#if defined(_WIN32)
  HANDLE notification = INVALID_HANDLE_VALUE;
#endif
};

namespace {
bool statFile(const fs::path& file, int64_t& time, uint64_t& size) {
  std::error_code error;
  const auto written = fs::last_write_time(file, error);
  if (error) return false;
  const auto bytes = fs::file_size(file, error);
  if (error) return false;
  time = static_cast<int64_t>(written.time_since_epoch().count());
  size = static_cast<uint64_t>(bytes);
  return true;
}

// The Library's files as they are now: the stores' `.json` files and the favourites.
LibraryFolder::Looks::Files lookAt(const fs::path& root_) {
  LibraryFolder::Looks::Files files;
  auto add = [&files](const fs::path& file) {
    LibraryFolder::Looks::File f;
    if (statFile(file, f.time, f.size)) files[file.string()] = f;
  };
  for (const char* store : {"entries", "generations"}) {
    std::error_code error;
    for (fs::directory_iterator it(root_ / store, error), end; !error && it != end; it.increment(error)) {
      std::error_code kind;
      if (it->is_regular_file(kind) && isLibraryFile(it->path())) add(it->path());
    }
  }
  add(root_ / "favourites.json");
  return files;
}
}  // namespace

LibraryFolder::LibraryFolder(fs::path root, [[maybe_unused]] Watching how) : root_(std::move(root)) {
  std::error_code error;
  for (const char* store : {"entries", "generations"}) fs::create_directories(root_ / store, error);
#if defined(__linux__)
  if (how == Watching::Native) {
    watch_ = new Watch;
    watch_->fd = inotify_init1(IN_NONBLOCK | IN_CLOEXEC);
    if (watch_->fd >= 0)
      for (const fs::path& folder : {root_, root_ / "entries", root_ / "generations"}) {
        const int wd = inotify_add_watch(watch_->fd, folder.c_str(), IN_CLOSE_WRITE | IN_MOVED_TO | IN_MOVED_FROM | IN_DELETE);
        if (wd >= 0) watch_->folders[wd] = folder;
      }
    return;
  }
#endif
  looks_ = new Looks;
#if defined(_WIN32)
  if (how == Watching::Native) {
    // A notification of the folder and what is under it (the stores): it rings for any change, this holder's own too, and the look
    // that follows tells whose. Without one (it could not be made) the look is taken a few times a second.
    looks_->notification = FindFirstChangeNotificationW(root_.c_str(), TRUE, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_SIZE | FILE_NOTIFY_CHANGE_LAST_WRITE);
    looks_->throttled = looks_->notification == INVALID_HANDLE_VALUE;
  }
#elif !defined(__linux__)
  looks_->throttled = how == Watching::Native;  // macOS: no watcher yet, a look a few times a second
#endif
  looks_->known = lookAt(root_);
}

LibraryFolder::~LibraryFolder() {
#if defined(__linux__)
  if (watch_ && watch_->fd >= 0) close(watch_->fd);
#endif
#if defined(_WIN32)
  if (looks_ && looks_->notification != INVALID_HANDLE_VALUE) FindCloseChangeNotification(looks_->notification);
#endif
  delete watch_;
  delete looks_;
}


// `written` is what this holder wrote, looked at before it was renamed into place (a rename keeps size and time): looking at `file`
// afterwards could record another instance's write, made in between, as this one's and never tell of it.
void LibraryFolder::settled(const fs::path& file, int64_t time, uint64_t size) {
  if (looks_) looks_->known[file.string()] = Looks::File{time, size};
}

void LibraryFolder::forgotten(const fs::path& file) {
  if (looks_) looks_->known.erase(file.string());
}

void LibraryFolder::expect([[maybe_unused]] const fs::path& file) {
#if defined(__linux__)
  if (watch_) watch_->expected.insert(file.string());
#endif
}

void LibraryFolder::unexpect([[maybe_unused]] const fs::path& file) {
#if defined(__linux__)
  if (!watch_) return;
  const auto own = watch_->expected.find(file.string());
  if (own != watch_->expected.end()) watch_->expected.erase(own);
#endif
}

bool LibraryFolder::changedByOthers() {
  if (looks_) {
#if defined(_WIN32)
    if (looks_->notification != INVALID_HANDLE_VALUE) {
      if (WaitForSingleObject(looks_->notification, 0) != WAIT_OBJECT_0) return false;
      FindNextChangeNotification(looks_->notification);  // re-armed before the look, so a change during it rings again
    }
#endif
    if (looks_->throttled) {
      const auto now = std::chrono::steady_clock::now();
      if (now - looks_->last < std::chrono::milliseconds(250)) return false;
      looks_->last = now;
    }
    Looks::Files now = lookAt(root_);
    const bool others = now != looks_->known;
    looks_->known = std::move(now);
    return others;
  }
#if defined(__linux__)
  if (!watch_ || watch_->fd < 0) return false;
  bool others = false;
  alignas(inotify_event) char buffer[16384];
  for (;;) {
    const ssize_t n = read(watch_->fd, buffer, sizeof buffer);
    if (n <= 0) break;  // EAGAIN: nothing more
    for (ssize_t at = 0; at < n;) {
      const auto* event = reinterpret_cast<const inotify_event*>(buffer + at);
      at += static_cast<ssize_t>(sizeof(inotify_event) + event->len);
      if (event->mask & IN_Q_OVERFLOW) {  // some notifications were lost: assume the worst
        watch_->expected.clear();
        others = true;
        continue;
      }
      if (event->len == 0 || event->name[0] == '.' || event->name[0] == '\0') continue;  // not a file of ours (temporary files start with a dot)
      const auto folder = watch_->folders.find(event->wd);
      if (folder == watch_->folders.end()) continue;
      if (event->mask & IN_CLOSE_WRITE) {
        // A file written in place (copied in by hand, say). Our own writes arrive as a rename, never as this.
        others = true;
        continue;
      }
      const auto own = watch_->expected.find((folder->second / event->name).string());
      if (own != watch_->expected.end()) watch_->expected.erase(own);
      else others = true;
    }
  }
  return others;
#else
  return false;
#endif
}

bool LibraryFolder::ensure(std::string_view store) {
  if (!knownStore(store)) return false;
  std::error_code error;
  fs::create_directories(root_ / std::string(store), error);
  return !error;
}

bool LibraryFolder::writeFile(const fs::path& file, std::string_view json) {
  // Written aside and renamed, so that no other instance ever reads half a file.
  static std::atomic<unsigned> counter{0};
#if defined(_WIN32)
  const int process = _getpid();
#else
  const int process = static_cast<int>(getpid());
#endif
  fs::path aside = file.parent_path() / ("." + file.filename().string() + "." + std::to_string(process) + "." + std::to_string(counter++) + ".tmp");
  std::error_code error;
  {
    std::ofstream out(aside, std::ios::binary);
    out.write(json.data(), static_cast<std::streamsize>(json.size()));
    if (!out.flush()) error = std::make_error_code(std::errc::io_error);
  }
  if (!error) {
    Looks::File written;
    const bool looked = statFile(aside, written.time, written.size);
    expect(file);
    renameReplacing(aside, file, error);
    if (error) unexpect(file);
    else if (looked) settled(file, written.time, written.size);
    else forgotten(file);  // not looked at: the next look finds it and tells of it, as of another's
  }
  if (error) fs::remove(aside, error);
  return !error;
}

LibraryFolder::Stored LibraryFolder::getAll(std::string_view store) {
  Stored stored;
  std::error_code error;
  fs::directory_iterator it, end;
  if (ensure(store)) it = fs::directory_iterator(root_ / std::string(store), error);
  if (!knownStore(store) || error) {
    stored.ok = false;
    return stored;
  }
  for (; it != end; it.increment(error)) {
    if (error) break;
    std::error_code kind;
    if (!it->is_regular_file(kind) || !isLibraryFile(it->path())) continue;
    std::ifstream in(it->path(), std::ios::binary);
    std::ostringstream text;
    text << in.rdbuf();
    if (in.bad() || !isJson(text.str(), Shape::Object)) stored.damaged.push_back(it->path().filename().string());
    else stored.items.push_back(text.str());
  }
  if (error) stored.ok = false;
  return stored;
}

bool LibraryFolder::put(std::string_view store, std::string_view id, std::string_view json) {
  const std::string name = fileName(id);
  if (!ensure(store) || id.empty() || name.size() > kLongestName || !isJson(json, Shape::Object)) return false;
  return writeFile(root_ / std::string(store) / (name + ".json"), json);
}

bool LibraryFolder::remove(std::string_view store, std::string_view id) {
  const std::string name = fileName(id);
  if (!ensure(store) || id.empty() || name.size() > kLongestName) return false;
  const fs::path file = root_ / std::string(store) / (name + ".json");
  std::error_code error;
  const bool existed = fs::exists(file, error);
  if (existed) expect(file);
  fs::remove(file, error);
  if (error && existed) unexpect(file);
  forgotten(file);
  return !error;
}

bool LibraryFolder::clear(std::string_view store) {
  if (!ensure(store)) return false;
  bool ok = true;
  std::error_code error;
  std::vector<fs::path> files;
  for (fs::directory_iterator it(root_ / std::string(store), error), end; !error && it != end; it.increment(error))
    if (isLibraryFile(it->path())) files.push_back(it->path());
  for (const fs::path& file : files) {
    expect(file);
    std::error_code removed;
    if (!fs::remove(file, removed) || removed) unexpect(file);  // it was not there, or could not go: no notification comes
    forgotten(file);
    if (removed) ok = false;
  }
  return ok && !error;
}

bool LibraryFolder::readFavourites(std::string& json) {
  std::ifstream in(root_ / "favourites.json", std::ios::binary);
  if (!in) return false;
  std::ostringstream text;
  text << in.rdbuf();
  if (!isJson(text.str(), Shape::Array)) return false;
  json = text.str();
  return true;
}

bool LibraryFolder::writeFavourites(std::string_view json) {
  std::error_code error;
  fs::create_directories(root_, error);
  return isJson(json, Shape::Array) && writeFile(root_ / "favourites.json", json);
}

}  // namespace otomancer
