// Where the Plugin keeps the user's provider keys (docs/privacy.md, Plugin): the OS keychain where there is one, and a file only the
// user can read where there is none (Linux without a running keyring). The page keeps no key in its own storage: it reads the keys
// object (the text the web app keeps under `otomancer.keys`) from here when the window opens and hands it back when it changes.
//
// The vault holds one secret, that text. `Keychain` is the seam: the real one (src/key_vault.cpp) talks to libsecret, loaded at run
// time so that a machine without it still runs the Plugin; tests give it a fake, and never touch a real keychain.
#pragma once
#include <filesystem>
#include <memory>
#include <string>

namespace otomancer {

class Keychain {
 public:
  enum class Status { Found, Missing, Unavailable };  // Unavailable: no keychain service is running (or the call failed)
  virtual ~Keychain() = default;
  virtual Status lookup(std::string& secret) = 0;
  virtual bool store(const std::string& secret) = 0;
  virtual bool clear() = 0;  // true when nothing is left (also when nothing was there)
};

// A store that keeps small blobs by number, which is what Windows' Credential Manager is (a credential holds at most 2560 bytes, and
// the keys object of a player with several providers can be longer). `makeChunkedKeychain` keeps one secret over as many as it takes.
class BlobStore {
 public:
  virtual ~BlobStore() = default;
  virtual size_t maxBlob() const = 0;
  virtual Keychain::Status read(unsigned index, std::string& blob) = 0;
  virtual bool write(unsigned index, const std::string& blob) = 0;
  virtual bool remove(unsigned index) = 0;  // true when it is gone (also when it was never there)
  // Held for the whole of a save, a read or a forgetting, so that two instances or two DAWs never interleave them. false: it could not
  // be taken, and nothing is then done. Every `lock` that returns true is followed by one `unlock`.
  virtual bool lock() { return true; }
  virtual void unlock() {}
};
// The secret is cut into blobs of a generation (one of two ranges of numbers); blob 0, the head, names the generation, the count and a
// checksum of the whole, and is written last, after which the other generation's blobs are removed. A save that fails at any point
// therefore leaves the previous secret, which the head still names, readable; and a read finds a secret whole or not at all.
std::unique_ptr<Keychain> makeChunkedKeychain(std::unique_ptr<BlobStore> store);

// The OS keychain: libsecret on Linux (found with dlopen, so it is no build or load dependency), Credential Manager on Windows, nothing
// on macOS yet (it has no window). Null when the service is not there or `OTOMANCER_KEYCHAIN=off` is set (tests, headless).
// `OTOMANCER_KEYCHAIN_NAME` (Windows) replaces the credentials' name, so that a test never touches the player's own.
std::unique_ptr<Keychain> openOsKeychain();

class KeyVault {
 public:
  enum class Where { None, Keychain, File };
  struct Reading {
    bool ok = false;
    std::string text;  // empty when there are no keys
    Where where = Where::None;
  };
  // `keychain` may be null; `file` may be empty (no per-user folder), then only the keychain is used.
  KeyVault(std::unique_ptr<Keychain> keychain, std::filesystem::path file);

  // The keys object. The keychain first, then the file (keys saved while no keychain ran, or by an older run of it).
  Reading read();
  // Saves the keys object: in the keychain when it takes it (the file is then removed), else in the file with mode 0600. `where`
  // says which; ok is false when neither took it, and nothing is then claimed saved.
  Reading write(const std::string& text);
  // Forgets them everywhere.
  bool clear();

  // The default vault: the OS keychain and `<per-user folder>/keys.json`.
  static KeyVault openDefault();

 private:
  bool writeFile(const std::string& text);
  std::unique_ptr<Keychain> keychain_;
  std::filesystem::path file_;
};

}  // namespace otomancer
