#include "key_vault.h"

#include <atomic>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <system_error>

#include "library_folder.h"  // userDataFolder

#if defined(__linux__)
#include <dlfcn.h>
#endif
#if !defined(_WIN32)
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace otomancer {

namespace fs = std::filesystem;

namespace {

#if defined(__linux__)
// libsecret's own declarations, copied (the library's headers are not needed to build, and its package is not needed to run the Plugin).
// The layout of SecretSchema is part of the library's ABI (libsecret-1, secret-schema.h).
struct GError {
  unsigned domain;
  int code;
  char* message;
};
struct SecretSchemaAttribute {
  const char* name;
  int type;  // SECRET_SCHEMA_ATTRIBUTE_STRING = 0
};
struct SecretSchema {
  const char* name;
  int flags;  // SECRET_SCHEMA_NONE = 0
  SecretSchemaAttribute attributes[32];
  int reserved;
  void* reserved1;
  void* reserved2;
  void* reserved3;
  void* reserved4;
  void* reserved5;
  void* reserved6;
  void* reserved7;
};

using StoreFn = int (*)(const SecretSchema*, const char* collection, const char* label, const char* password, void* cancellable, GError** error, ...);
using LookupFn = char* (*)(const SecretSchema*, void* cancellable, GError** error, ...);
using ClearFn = int (*)(const SecretSchema*, void* cancellable, GError** error, ...);
using FreeFn = void (*)(char*);
using ErrorFreeFn = void (*)(GError*);

// The keys object is one secret, found by these attributes. Other programs' secrets in the keyring are never looked at.
const SecretSchema kSchema = {"app.otomancer.otomancer.keys", 0, {{"purpose", 0}, {nullptr, 0}}, 0, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr, nullptr};

class LibsecretKeychain : public Keychain {
 public:
  static std::unique_ptr<LibsecretKeychain> open() {
    void* lib = ::dlopen("libsecret-1.so.0", RTLD_NOW | RTLD_LOCAL);
    if (!lib) return nullptr;
    auto k = std::unique_ptr<LibsecretKeychain>(new LibsecretKeychain());
    k->store_ = reinterpret_cast<StoreFn>(::dlsym(lib, "secret_password_store_sync"));
    k->lookup_ = reinterpret_cast<LookupFn>(::dlsym(lib, "secret_password_lookup_sync"));
    k->clear_ = reinterpret_cast<ClearFn>(::dlsym(lib, "secret_password_clear_sync"));
    k->free_ = reinterpret_cast<FreeFn>(::dlsym(lib, "secret_password_free"));
    void* glib = ::dlopen("libglib-2.0.so.0", RTLD_NOW | RTLD_LOCAL);  // already loaded by libsecret
    if (glib) k->errorFree_ = reinterpret_cast<ErrorFreeFn>(::dlsym(glib, "g_error_free"));
    if (!k->store_ || !k->lookup_ || !k->clear_ || !k->free_) return nullptr;
    return k;
  }
  Status lookup(std::string& secret) override {
    GError* error = nullptr;
    char* found = lookup_(&kSchema, nullptr, &error, "purpose", "keys", static_cast<const char*>(nullptr));
    if (error) {
      drop(error);
      return Status::Unavailable;
    }
    if (!found) return Status::Missing;
    secret = found;
    free_(found);
    return Status::Found;
  }
  bool store(const std::string& secret) override {
    GError* error = nullptr;
    const int ok = store_(&kSchema, "default", "Otomancer provider keys", secret.c_str(), nullptr, &error, "purpose", "keys", static_cast<const char*>(nullptr));
    if (error) drop(error);
    return ok != 0 && !error;
  }
  bool clear() override {
    GError* error = nullptr;
    clear_(&kSchema, nullptr, &error, "purpose", "keys", static_cast<const char*>(nullptr));  // false: nothing was there
    if (error) {
      drop(error);
      return false;
    }
    return true;
  }

 private:
  LibsecretKeychain() = default;
  void drop(GError* error) const {
    if (errorFree_) errorFree_(error);  // else a few bytes leak, once per failed call
  }
  StoreFn store_ = nullptr;
  LookupFn lookup_ = nullptr;
  ClearFn clear_ = nullptr;
  FreeFn free_ = nullptr;
  ErrorFreeFn errorFree_ = nullptr;
};
#endif

}  // namespace

std::unique_ptr<Keychain> openOsKeychain() {
  const char* off = std::getenv("OTOMANCER_KEYCHAIN");
  if (off && std::strcmp(off, "off") == 0) return nullptr;
#if defined(__linux__)
  return LibsecretKeychain::open();
#else
  return nullptr;  // the macOS Keychain and Windows' Credential Manager come with their windows' last tickets
#endif
}

KeyVault::KeyVault(std::unique_ptr<Keychain> keychain, fs::path file) : keychain_(std::move(keychain)), file_(std::move(file)) {}

KeyVault KeyVault::openDefault() {
#if defined(_WIN32)
  // No Credential Manager yet (#33): keys are never put in a plain file there. A save fails, and the window keeps the keys until it closes.
  return KeyVault(nullptr, fs::path());
#endif
  const fs::path folder = userDataFolder();
  return KeyVault(openOsKeychain(), folder.empty() ? fs::path() : folder / "keys.json");
}

KeyVault::Reading KeyVault::read() {
  Reading r;
  // The file first: it is only written when the keychain would not take a save, and a save into the keychain removes it, so where both
  // exist the file is the newer one (a locked keyring must not give back keys older than the ones saved since).
  std::error_code ec;
  if (!file_.empty() && fs::is_regular_file(file_, ec)) {
    std::ifstream in(file_, std::ios::binary);
    std::ostringstream text;
    text << in.rdbuf();
    if (in.bad()) return r;  // unreadable: nothing is claimed
    r.ok = true;
    r.text = text.str();
    r.where = Where::File;
    return r;
  }
  if (keychain_) {
    std::string secret;
    if (keychain_->lookup(secret) == Keychain::Status::Found) {
      r.ok = true;
      r.text = std::move(secret);
      r.where = Where::Keychain;
      return r;
    }
  }
  r.ok = true;  // no keys yet (or no place that could hold them)
  return r;
}

bool KeyVault::writeFile(const std::string& text) {
  if (file_.empty()) return false;
  std::error_code ec;
  fs::create_directories(file_.parent_path(), ec);
  if (ec) return false;
  static std::atomic<unsigned> counter{0};  // two instances (or processes) saving at once never share a temporary name
  const fs::path temp = file_.parent_path() / (".keys." + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + "." + std::to_string(counter++) + ".tmp");
#if defined(_WIN32)
  {
    std::ofstream out(temp, std::ios::binary | std::ios::trunc);
    out.write(text.data(), static_cast<std::streamsize>(text.size()));
    if (!out) return false;
  }
#else
  const int fd = ::open(temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC, 0600);  // the user alone, from the first byte
  if (fd < 0) return false;
  size_t done = 0;
  while (done < text.size()) {
    const ssize_t n = ::write(fd, text.data() + done, text.size() - done);
    if (n <= 0) {
      ::close(fd);
      ::unlink(temp.c_str());
      return false;
    }
    done += static_cast<size_t>(n);
  }
  const bool synced = ::fsync(fd) == 0;
  ::close(fd);
  if (!synced) {
    ::unlink(temp.c_str());
    return false;
  }
#endif
  fs::rename(temp, file_, ec);
  if (ec) {
    fs::remove(temp, ec);
    return false;
  }
  return true;
}

KeyVault::Reading KeyVault::write(const std::string& text) {
  Reading r;
  if (keychain_ && keychain_->store(text)) {
    std::error_code ec;
    if (!file_.empty()) fs::remove(file_, ec);  // the plain file must not outlive the move into the keychain
    r.ok = true;
    r.text = text;
    r.where = Where::Keychain;
    return r;
  }
  if (writeFile(text)) {
    if (keychain_) keychain_->clear();  // best effort: an older secret that stays is overruled by this newer file when read
    r.ok = true;
    r.text = text;
    r.where = Where::File;
  }
  return r;
}

bool KeyVault::clear() {
  bool ok = true;
  if (keychain_ && !keychain_->clear()) {
    std::string left;
    // A keychain that is not running holds nothing we could have put there; one that is and still holds the secret is a failure.
    if (keychain_->lookup(left) == Keychain::Status::Found) ok = false;
  }
  std::error_code ec;
  if (!file_.empty() && fs::exists(file_, ec)) ok = fs::remove(file_, ec) && ok;
  return ok;
}

}  // namespace otomancer
