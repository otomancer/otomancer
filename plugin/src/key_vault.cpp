#include "key_vault.h"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <condition_variable>
#include <cwchar>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <mutex>
#include <sstream>
#include <system_error>
#include <thread>

#include "library_folder.h"  // userDataFolder

#if defined(__linux__) || defined(__APPLE__)
#include <dlfcn.h>
#endif
#if defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#endif
#if defined(_WIN32)
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincred.h>
#else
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


#if defined(__APPLE__)
// The login Keychain, through the legacy (file based) keychain that an unsigned program can use: the data protection keychain, which
// `kSecUseDataProtectionKeychain` would ask for, answers -34018 to a program with no entitlement (the spike, #34). One generic
// password item, service "app.otomancer.otomancer.keys" (OTOMANCER_KEYCHAIN_NAME replaces it, so that a test never touches the player's
// own), account "keys".
//
// Whose item it is: the process that makes these calls is the Plugin host's (Reaper, Bitwig), not the Plugin. An item is created with an
// access list that any application may use, so that another DAW, another build of the Plugin (an ad hoc signature is a different identity
// with every build) and the Plugin after an upgrade read it with no dialog. The price is that any program of the same user can read it
// too, which is what a file only the user can read allows as well. An item made by anything else, with a narrower list, asks the user
// (a dialog nobody may answer in time): the bounded keychain below gives up on that after its deadline.
template <class T>
struct Cf {
  T ref = nullptr;
  Cf() = default;
  explicit Cf(T r) : ref(r) {}
  Cf(const Cf&) = delete;
  Cf& operator=(const Cf&) = delete;
  ~Cf() {
    if (ref) CFRelease(ref);
  }
  operator T() const { return ref; }
};

// Diagnostics for the tests (OTOMANCER_KEYCHAIN_DEBUG): what a call returned, and the access list an item is made with.
bool keychainDebug() {
  static const bool on = std::getenv("OTOMANCER_KEYCHAIN_DEBUG") != nullptr;
  return on;
}
void say(const char* what, OSStatus status) {
  if (keychainDebug()) std::fprintf(stderr, "keychain[%d]: %s -> OSStatus %d\n", static_cast<int>(::getpid()), what, static_cast<int>(status));
}
std::string textOf(CFStringRef s) {
  if (!s) return "(none)";
  char buffer[512];
  return CFStringGetCString(s, buffer, sizeof buffer, kCFStringEncodingUTF8) ? buffer : "(unreadable)";
}

class MacKeychain : public Keychain {
 public:
  // A name that is set and cannot be used (empty, too long) is no name: null, never the real one.
  static std::unique_ptr<MacKeychain> open() {
    std::string service = "app.otomancer.otomancer.keys";
    if (const char* name = std::getenv("OTOMANCER_KEYCHAIN_NAME")) {
      if (name[0] == '\0' || std::strlen(name) > 200) return nullptr;
      service = name;
    }
    return std::unique_ptr<MacKeychain>(new MacKeychain(std::move(service)));
  }
  Status lookup(std::string& secret) override {
    Cf<CFMutableDictionaryRef> query(base());
    CFDictionarySetValue(query, kSecReturnData, kCFBooleanTrue);
    CFDictionarySetValue(query, kSecMatchLimit, kSecMatchLimitOne);
    if (std::getenv("OTOMANCER_KEYCHAIN_NOUI")) CFDictionarySetValue(query, kSecUseAuthenticationUI, kSecUseAuthenticationUIFail);  // tests: no dialog
    CFTypeRef found = nullptr;
    const OSStatus status = SecItemCopyMatching(query, &found);
    say("lookup", status);
    Cf<CFTypeRef> hold(found);
    if (status == errSecSuccess) {
      if (!found || CFGetTypeID(found) != CFDataGetTypeID()) return Status::Unavailable;
      const CFDataRef data = static_cast<CFDataRef>(found);
      secret.assign(reinterpret_cast<const char*>(CFDataGetBytePtr(data)), static_cast<size_t>(CFDataGetLength(data)));
      return Status::Found;
    }
    if (status == errSecItemNotFound) return Status::Missing;
    return denied(status) ? Status::Blocked : Status::Unavailable;
  }
  bool store(const std::string& secret) override { return save(secret) == Outcome::Saved; }
  Outcome save(const std::string& secret) override {
    Cf<CFDataRef> data(CFDataCreate(kCFAllocatorDefault, reinterpret_cast<const UInt8*>(secret.data()), static_cast<CFIndex>(secret.size())));
    if (!data) return Outcome::Unavailable;
    Cf<CFMutableDictionaryRef> add(base());
    CFDictionarySetValue(add, kSecValueData, data);
    Cf<CFStringRef> label(CFStringCreateWithCString(kCFAllocatorDefault, "Otomancer provider keys", kCFStringEncodingUTF8));
    CFDictionarySetValue(add, kSecAttrLabel, label);
    Cf<SecAccessRef> access(anyApplication());
    if (access) CFDictionarySetValue(add, kSecAttrAccess, access);
    OSStatus status = SecItemAdd(add, nullptr);
    say("add", status);
    if (status == errSecSuccess) reshapeAccess();
    if (status == errSecDuplicateItem) {
      Cf<CFMutableDictionaryRef> query(base());
      Cf<CFMutableDictionaryRef> change(CFDictionaryCreateMutable(kCFAllocatorDefault, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks));
      CFDictionarySetValue(change, kSecValueData, data);
      status = SecItemUpdate(query, change);
      say("update", status);
    }
    if (status == errSecSuccess) return Outcome::Saved;
    return denied(status) ? Outcome::Refused : Outcome::Unavailable;
  }
  bool clear() override {
    Cf<CFMutableDictionaryRef> query(base());
    const OSStatus status = SecItemDelete(query);
    say("delete", status);
    return status == errSecSuccess || status == errSecItemNotFound;
  }

 private:
  explicit MacKeychain(std::string service) : service_(std::move(service)) {}
  // The user said no to the keychain's dialog, or could not be asked and the answer is "authentication failed": not "no keychain".
  static bool denied(OSStatus status) { return status == errSecUserCanceled || status == errSecAuthFailed; }
  CFMutableDictionaryRef base() const {
    CFMutableDictionaryRef query = CFDictionaryCreateMutable(kCFAllocatorDefault, 0, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFDictionarySetValue(query, kSecClass, kSecClassGenericPassword);
    CFStringRef service = CFStringCreateWithCString(kCFAllocatorDefault, service_.c_str(), kCFStringEncodingUTF8);
    CFDictionarySetValue(query, kSecAttrService, service);
    CFRelease(service);
    CFDictionarySetValue(query, kSecAttrAccount, CFSTR("keys"));
    return query;
  }
  // An experiment of the tests (OTOMANCER_KEYCHAIN_ACL 3 and 4): the access list the system made for the item, shown, and with 3 opened.
  void reshapeAccess() const {
    const char* v = std::getenv("OTOMANCER_KEYCHAIN_ACL");
    const int variant = v ? std::atoi(v) : 1;
    if (variant < 3) return;
    Cf<CFMutableDictionaryRef> query(base());
    CFDictionarySetValue(query, kSecReturnRef, kCFBooleanTrue);
    CFDictionarySetValue(query, kSecMatchLimit, kSecMatchLimitOne);
    CFTypeRef found = nullptr;
    say("find the item's reference", SecItemCopyMatching(query, &found));
    Cf<CFTypeRef> hold(found);
    if (!found) return;
    SecAccessRef access = nullptr;
    OSStatus got = SecKeychainItemCopyAccess(static_cast<SecKeychainItemRef>(const_cast<void*>(found)), &access);
    say("copy the item's access", got);
    Cf<SecAccessRef> holdAccess(access);
    if (got != errSecSuccess || !access) return;
    CFArrayRef acls = nullptr;
    if (SecAccessCopyACLList(access, &acls) != errSecSuccess || !acls) return;
    for (CFIndex i = 0; i < CFArrayGetCount(acls); ++i) {
      SecACLRef acl = static_cast<SecACLRef>(const_cast<void*>(CFArrayGetValueAtIndex(acls, i)));
      CFArrayRef apps = nullptr;
      CFStringRef description = nullptr;
      SecKeychainPromptSelector selector = 0;
      const OSStatus c = SecACLCopyContents(acl, &apps, &description, &selector);
      CFArrayRef auths = SecACLCopyAuthorizations(acl);
      std::string list;
      for (CFIndex j = 0; auths && j < CFArrayGetCount(auths); ++j) list += textOf(static_cast<CFStringRef>(CFArrayGetValueAtIndex(auths, j))) + " ";
      std::fprintf(stderr, "keychain item acl %ld: contents %d, apps %ld, selector %u, authorizations: %s, description: %.300s\n", static_cast<long>(i), static_cast<int>(c),
                   apps ? static_cast<long>(CFArrayGetCount(apps)) : -1L, static_cast<unsigned>(selector), list.c_str(), textOf(description).c_str());
      const bool partition = list.find("PartitionID") != std::string::npos;
      if (variant == 3 && c == errSecSuccess && !partition) say("open the item's acl", SecACLSetContents(acl, nullptr, description, 0));
      if (auths) CFRelease(auths);
      if (apps) CFRelease(apps);
      if (description) CFRelease(description);
    }
    CFRelease(acls);
    if (variant == 3) say("set the item's access", SecKeychainItemSetAccess(static_cast<SecKeychainItemRef>(const_cast<void*>(found)), access));
  }
  // An access object whose every entry trusts any application (an application list of NULL). Null if it could not be made: the item
  // then gets the default one, which trusts the process that made it.
  static SecAccessRef anyApplication() {
    const char* v = std::getenv("OTOMANCER_KEYCHAIN_ACL");  // an experiment of the tests: which way of making the access list
    const int variant = v ? std::atoi(v) : 1;
    if (variant == 0) return nullptr;  // the default one
    SecAccessRef access = nullptr;
    if (SecAccessCreate(CFSTR("Otomancer provider keys"), nullptr, &access) != errSecSuccess || !access) return nullptr;
    CFArrayRef acls = nullptr;
    if (SecAccessCopyACLList(access, &acls) == errSecSuccess && acls) {
      for (CFIndex i = 0; i < CFArrayGetCount(acls); ++i) {
        SecACLRef acl = static_cast<SecACLRef>(const_cast<void*>(CFArrayGetValueAtIndex(acls, i)));
        CFArrayRef apps = nullptr;
        CFStringRef description = nullptr;
        SecKeychainPromptSelector selector = 0;
        const OSStatus got = SecACLCopyContents(acl, &apps, &description, &selector);
        if (keychainDebug()) {
          CFArrayRef auths = SecACLCopyAuthorizations(acl);
          std::string list;
          for (CFIndex j = 0; auths && j < CFArrayGetCount(auths); ++j) list += textOf(static_cast<CFStringRef>(CFArrayGetValueAtIndex(auths, j))) + " ";
          std::fprintf(stderr, "keychain acl %ld: contents %d, apps %ld, description '%s', selector %u, authorizations: %s\n", static_cast<long>(i), static_cast<int>(got),
                       apps ? static_cast<long>(CFArrayGetCount(apps)) : -1L, textOf(description).c_str(), static_cast<unsigned>(selector), list.c_str());
          if (auths) CFRelease(auths);
        }
        if (variant == 1 && got == errSecSuccess) say("set acl", SecACLSetContents(acl, nullptr, description, 0));
        if (apps) CFRelease(apps);
        if (description) CFRelease(description);
      }
      CFRelease(acls);
    }
    return access;
  }
  std::string service_;
};
#endif

#if defined(_WIN32)
// Windows' Credential Manager: generic credentials of the user, named "<name>/<index>" (the name is "Otomancer/keys"), one blob each.
// They are kept for this machine (CRED_PERSIST_LOCAL_MACHINE): found again after a restart, and not roamed with the profile.
class CredentialBlobs : public BlobStore {
 public:
  // The credentials' name: "Otomancer/keys", or OTOMANCER_KEYCHAIN_NAME where that is set. A name that is set and cannot be used (empty,
  // or too long) is no name at all: null, never the real one (a test that set it must not reach the player's own keys).
  static std::unique_ptr<CredentialBlobs> open() {
    std::wstring value(256, L'\0');
    SetLastError(0);
    const DWORD n = GetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN_NAME", value.data(), static_cast<DWORD>(value.size()));
    std::wstring name = L"Otomancer/keys";
    if (n == 0 && GetLastError() != ERROR_ENVVAR_NOT_FOUND) return nullptr;  // set, and empty
    if (n >= value.size()) return nullptr;                                      // set, and too long
    if (n > 0) {
      value.resize(n);
      name = value;
    }
    auto blobs = std::unique_ptr<CredentialBlobs>(new CredentialBlobs(name));
    if (!blobs->mutex_) return nullptr;
    return blobs;
  }
  ~CredentialBlobs() override {
    if (mutex_) CloseHandle(mutex_);
  }
  // One save, read or forgetting at a time on the machine's session, whichever instance or DAW makes it.
  bool lock() override {
    const DWORD r = WaitForSingleObject(mutex_, 10000);
    return r == WAIT_OBJECT_0 || r == WAIT_ABANDONED;  // abandoned: its owner died; the checksum covers what it left
  }
  void unlock() override { ReleaseMutex(mutex_); }
  size_t maxBlob() const override { return CRED_MAX_CREDENTIAL_BLOB_SIZE; }
  Keychain::Status read(unsigned index, std::string& blob) override {
    PCREDENTIALW found = nullptr;
    if (!CredReadW(target(index).c_str(), CRED_TYPE_GENERIC, 0, &found)) return GetLastError() == ERROR_NOT_FOUND ? Keychain::Status::Missing : Keychain::Status::Unavailable;
    blob.assign(reinterpret_cast<const char*>(found->CredentialBlob), found->CredentialBlobSize);
    CredFree(found);
    return Keychain::Status::Found;
  }
  bool write(unsigned index, const std::string& blob) override {
    const std::wstring target = this->target(index);
    CREDENTIALW credential = {};
    credential.Type = CRED_TYPE_GENERIC;
    credential.TargetName = const_cast<LPWSTR>(target.c_str());
    credential.CredentialBlobSize = static_cast<DWORD>(blob.size());
    credential.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char*>(blob.data()));
    credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
    credential.UserName = const_cast<LPWSTR>(L"Otomancer");
    return CredWriteW(&credential, 0) != FALSE;
  }
  bool remove(unsigned index) override { return CredDeleteW(target(index).c_str(), CRED_TYPE_GENERIC, 0) || GetLastError() == ERROR_NOT_FOUND; }

 private:
  explicit CredentialBlobs(std::wstring name) : name_(std::move(name)) {
    // A mutex named after the credentials' name (a hash: a name has slashes, which a mutex's has not).
    uint64_t h = 1469598103934665603ull;
    for (wchar_t c : name_) h = (h ^ static_cast<uint64_t>(c)) * 1099511628211ull;
    wchar_t mutexName[64];
    swprintf(mutexName, 64, L"Local\\OtomancerKeys-%016llx", static_cast<unsigned long long>(h));
    mutex_ = CreateMutexW(nullptr, FALSE, mutexName);
  }
  std::wstring target(unsigned index) const { return name_ + L"/" + std::to_wstring(index); }
  std::wstring name_;
  HANDLE mutex_ = nullptr;
};
#endif

// FNV-1a: a check that the blobs read belong together, not a protection.
std::string checksumOf(const std::string& text) {
  uint64_t h = 1469598103934665603ull;
  for (unsigned char c : text) h = (h ^ c) * 1099511628211ull;
  char buffer[17];
  std::snprintf(buffer, sizeof buffer, "%016llx", static_cast<unsigned long long>(h));
  return buffer;
}

// Keeps the module the code is in loaded for good, so that a call still running on a thread of its own when the host unloads the Plugin
// does not return into unmapped code.
void keepModuleLoaded() {
#if defined(_WIN32)
  HMODULE ignored = nullptr;
  GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS, reinterpret_cast<LPCWSTR>(&keepModuleLoaded), &ignored);
#elif defined(__linux__) || defined(__APPLE__)
  Dl_info info;
  if (::dladdr(reinterpret_cast<void*>(&keepModuleLoaded), &info) && info.dli_fname) ::dlopen(info.dli_fname, RTLD_NOLOAD | RTLD_NODELETE | RTLD_LAZY);
#endif
}

// One call at a time, on a thread of its own, waited for until the deadline. The state outlives the keychain, so that a call still
// running when this is destroyed finishes into something that exists.
class BoundedKeychain : public Keychain {
 public:
  BoundedKeychain(std::unique_ptr<Keychain> inner, std::chrono::milliseconds deadline) : state_(std::make_shared<State>(std::move(inner))), deadline_(deadline) {}
  Status lookup(std::string& secret) override {
    Result r;
    if (!run([](Keychain& k, Result& out) { out.status = k.lookup(out.text); }, r)) return Status::Blocked;
    if (r.status == Status::Found) secret = std::move(r.text);
    return r.status;
  }
  bool store(const std::string& secret) override { return save(secret) == Outcome::Saved; }
  Outcome save(const std::string& secret) override {
    Result r;
    return run([secret](Keychain& k, Result& out) { out.outcome = k.save(secret); }, r) ? r.outcome : Outcome::Refused;
  }
  bool clear() override {
    Result r;
    return run([](Keychain& k, Result& out) { out.flag = k.clear(); }, r) && r.flag;
  }

 private:
  struct Result {
    Status status = Status::Blocked;
    Outcome outcome = Outcome::Refused;
    bool flag = false;
    std::string text;
  };
  struct State {
    explicit State(std::unique_ptr<Keychain> k) : inner(std::move(k)) {}
    std::unique_ptr<Keychain> inner;
    std::mutex mutex;
    std::condition_variable done;
    bool busy = false;      // a call is outstanding, also one that the waiting side has given up on
    bool finished = false;  // the call being waited for has returned
    bool gaveUp = false;    // the waiting side no longer waits: the call's thread clears `busy` itself
    Result result;
  };
  // true: the call answered in time and `out` has its result.
  template <class Work>
  bool run(Work work, Result& out) {
    const std::shared_ptr<State> state = state_;
    {
      std::lock_guard<std::mutex> lock(state->mutex);
      if (state->busy) return false;  // an earlier call still waits on the keychain: no second one behind it
      state->busy = true;
      state->finished = false;
      state->gaveUp = false;
    }
    try {
      std::thread([state, work] {
        Result r;
        work(*state->inner, r);
        std::lock_guard<std::mutex> lock(state->mutex);
        state->result = std::move(r);
        state->finished = true;
        if (state->gaveUp) state->busy = false;
        state->done.notify_all();
      }).detach();
    } catch (...) {
      std::lock_guard<std::mutex> lock(state->mutex);
      state->busy = false;
      return false;
    }
    std::unique_lock<std::mutex> lock(state->mutex);
    if (state->done.wait_for(lock, deadline_, [&] { return state->finished; })) {
      out = std::move(state->result);
      state->busy = false;
      return true;
    }
    state->gaveUp = true;
    lock.unlock();
    keepModuleLoaded();
    return false;
  }
  std::shared_ptr<State> state_;
  std::chrono::milliseconds deadline_;
};

class ChunkedKeychain : public Keychain {
 public:
  explicit ChunkedKeychain(std::unique_ptr<BlobStore> store) : store_(std::move(store)) {}
  Status lookup(std::string& secret) override {
    Held held(*store_);
    if (!held.ok) return Status::Unavailable;
    return lookupLocked(secret);
  }
  bool store(const std::string& secret) override {
    Held held(*store_);
    if (!held.ok) return false;
    const size_t room = store_->maxBlob();
    const size_t count = (secret.size() + room - 1) / room;
    if (room == 0 || count > static_cast<size_t>(kMostBlobs)) return false;
    // The generation the head does not name: the pieces of the secret that is kept now are not touched.
    long current = -1;
    std::string head;
    if (store_->read(0, head) == Status::Found) current = std::strtol(head.c_str(), nullptr, 10);
    const unsigned generation = current == 0 ? 1 : 0;
    removePieces(generation);  // what an earlier failed save left there
    for (size_t i = 0; i < count; ++i)
      if (!store_->write(pieceIndex(generation, i), secret.substr(i * room, room))) {
        removePieces(generation);
        return false;
      }
    char text[64];
    std::snprintf(text, sizeof text, "%u %zu %s\n", generation, count, checksumOf(secret).c_str());
    if (!store_->write(0, text)) {  // the head names the new secret; until it is written, the old one is the secret
      removePieces(generation);
      return false;
    }
    removePieces(generation == 0 ? 1 : 0);  // the old generation, now unnamed
    return true;
  }
  bool clear() override {
    Held held(*store_);
    if (!held.ok) return false;
    bool ok = store_->remove(0);  // the head first: what is left then reads as nothing
    ok = removePieces(0) && ok;
    ok = removePieces(1) && ok;
    return ok;
  }

 private:
  struct Held {
    explicit Held(BlobStore& s) : store(s), ok(s.lock()) {}
    ~Held() {
      if (ok) store.unlock();
    }
    BlobStore& store;
    bool ok;
  };
  static constexpr long kMostBlobs = 64;
  static unsigned pieceIndex(unsigned generation, size_t i) { return 1 + generation * 100 + static_cast<unsigned>(i); }
  // Every piece of a generation, going on past one that will not go; true when all are gone.
  bool removePieces(unsigned generation) {
    bool ok = true;
    for (long i = 0; i < kMostBlobs; ++i) ok = store_->remove(pieceIndex(generation, static_cast<size_t>(i))) && ok;
    return ok;
  }
  Status lookupLocked(std::string& secret) {
    for (int attempt = 0; attempt < 3; ++attempt) {  // a save by a process that does not lock, in the middle of the read: look again
      std::string head;
      const Status status = store_->read(0, head);
      if (status != Status::Found) return status;
      unsigned generation = 0;
      unsigned long long count = 0;
      char sum[17] = {};
      if (std::sscanf(head.c_str(), "%u %llu %16s", &generation, &count, sum) != 3 || generation > 1 || count > static_cast<unsigned long long>(kMostBlobs)) return Status::Missing;  // not ours
      std::string joined;
      bool whole = true;
      for (unsigned long long i = 0; i < count && whole; ++i) {
        std::string piece;
        const Status s = store_->read(pieceIndex(generation, static_cast<size_t>(i)), piece);
        if (s == Status::Unavailable) return s;
        whole = s == Status::Found;
        joined += piece;
      }
      if (whole && checksumOf(joined) == sum) {
        secret = std::move(joined);
        return Status::Found;
      }
    }
    return Status::Unavailable;
  }
  std::unique_ptr<BlobStore> store_;
};

}  // namespace

std::unique_ptr<Keychain> makeChunkedKeychain(std::unique_ptr<BlobStore> store) { return std::make_unique<ChunkedKeychain>(std::move(store)); }

std::unique_ptr<Keychain> makeBoundedKeychain(std::unique_ptr<Keychain> inner, std::chrono::milliseconds deadline) {
  return std::make_unique<BoundedKeychain>(std::move(inner), deadline);
}

std::unique_ptr<Keychain> openOsKeychain() {
  const char* off = std::getenv("OTOMANCER_KEYCHAIN");
  if (off && std::strcmp(off, "off") == 0) return nullptr;
#if defined(__linux__)
  return LibsecretKeychain::open();
#elif defined(_WIN32)
  auto blobs = CredentialBlobs::open();
  return blobs ? makeChunkedKeychain(std::move(blobs)) : nullptr;
#else
  auto keychain = MacKeychain::open();
  if (!keychain) return nullptr;
  // A dialog that nobody answers must not hold the window, the keys' thread or a saving instance for ever. OTOMANCER_KEYCHAIN_DEADLINE_MS
  // is for tests.
  long ms = 10000;
  if (const char* set = std::getenv("OTOMANCER_KEYCHAIN_DEADLINE_MS")) ms = std::strtol(set, nullptr, 10) > 0 ? std::strtol(set, nullptr, 10) : ms;
  return makeBoundedKeychain(std::move(keychain), std::chrono::milliseconds(ms));
#endif
}

KeyVault::KeyVault(std::unique_ptr<Keychain> keychain, fs::path file) : KeyVault(std::move(keychain), std::move(file), Options{}) {}
KeyVault::KeyVault(std::unique_ptr<Keychain> keychain, fs::path file, Options options) : keychain_(std::move(keychain)), file_(std::move(file)), options_(options) {}

KeyVault KeyVault::openDefault() {
#if defined(_WIN32)
  // Credential Manager only: keys are never put in a plain file there. If it does not take a save, the save fails (the page says so) and
  // the window keeps the keys until it closes.
  return KeyVault(openOsKeychain(), fs::path());
#else
  const fs::path folder = userDataFolder();
#if defined(__APPLE__)
  return KeyVault(openOsKeychain(), folder.empty() ? fs::path() : folder / "keys.json", Options{true});  // keys.json of the build before the Keychain
#else
  return KeyVault(openOsKeychain(), folder.empty() ? fs::path() : folder / "keys.json");
#endif
#endif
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
    // The keychain takes the keys over, and the file goes only once it has given back the very same text; any other outcome leaves
    // the file as it is, and is what is read.
    if (options_.migrateFile && keychain_ && keychain_->save(r.text) == Keychain::Outcome::Saved) {
      std::string back;
      if (keychain_->lookup(back) == Keychain::Status::Found && back == r.text && fs::remove(file_, ec)) r.where = Where::Keychain;
    }
    return r;
  }
  if (keychain_) {
    std::string secret;
    const Keychain::Status status = keychain_->lookup(secret);
    if (status == Keychain::Status::Found) {
      r.ok = true;
      r.text = std::move(secret);
      r.where = Where::Keychain;
      return r;
    }
    if (status == Keychain::Status::Blocked) return r;  // the keys may well be there: not "no keys", so that nothing is saved over them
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
  renameReplacing(temp, file_, ec);
  if (ec) {
    fs::remove(temp, ec);
    return false;
  }
  return true;
}

KeyVault::Reading KeyVault::write(const std::string& text) {
  Reading r;
  if (keychain_) {
    const Keychain::Outcome outcome = keychain_->save(text);
    if (outcome == Keychain::Outcome::Saved) {
      std::error_code ec;
      if (!file_.empty()) fs::remove(file_, ec);  // the plain file must not outlive the move into the keychain
      r.ok = true;
      r.text = text;
      r.where = Where::Keychain;
      return r;
    }
    if (outcome == Keychain::Outcome::Refused) return r;  // there is a keychain and it said no: not a reason to write the keys in plain text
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
