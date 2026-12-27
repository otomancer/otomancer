// Where the Plugin keeps the user's provider keys (docs/privacy.md, Plugin): the OS keychain where there is one, and a file only the
// user can read where there is none (Linux without a running keyring). The page keeps no key in its own storage: it reads the keys
// object (the text the web app keeps under `otomancer.keys`) from here when the window opens and hands it back when it changes.
//
// The vault holds one secret, that text. `Keychain` is the seam: the real one (src/key_vault.cpp) talks to libsecret, loaded at run
// time so that a machine without it still runs the Plugin; tests give it a fake, and never touch a real keychain.
#pragma once
#include <chrono>
#include <filesystem>
#include <memory>
#include <string>

namespace otomancer {

class Keychain {
 public:
  // Unavailable: no keychain service is running (or the call failed). Blocked: there is one and it did not give the secret: nobody
  // answered its dialog in time, or the user said no. The keys are then neither "found" nor "not there", and nothing is claimed.
  enum class Status { Found, Missing, Unavailable, Blocked };
  // How a save ended. Unavailable: there is no usable keychain, so a file may take the keys. Refused: there is one and it would not
  // take them (the user said no, nobody answered its dialog): a file must not, or a "no" would put the keys in plain text.
  enum class Outcome { Saved, Unavailable, Refused };
  virtual ~Keychain() = default;
  virtual Status lookup(std::string& secret) = 0;
  virtual bool store(const std::string& secret) = 0;
  virtual Outcome save(const std::string& secret) { return store(secret) ? Outcome::Saved : Outcome::Unavailable; }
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

// How a macOS Keychain status (an OSStatus) is told: only "there is no usable keychain at all" (not available, no such keychain, no default
// keychain, no entitlement) is Unavailable, which lets a file take the keys; "item not found" is Missing; everything else, a refusal, a
// cancelled dialog, interaction not allowed, a duplicate or a status nobody knows, is a keychain that is there and did not let us in:
// Blocked on a read, Refused on a save. Pure, so that every OS tests it.
Keychain::Status keychainStatusFromOsStatus(int osStatus);
Keychain::Outcome keychainOutcomeFromOsStatus(int osStatus);

// Keeps the Plugin's module loaded for the rest of the process, so that a thread of its own that is still inside the keychain when the host
// unloads the Plugin does not return into unmapped code. Called when the first such thread starts. Windows: pins it; elsewhere it takes
// one more reference to the loaded image (dlopen), which the host's own dlclose cannot drop. false where it could not be done.
bool pinPluginModule();

// A keychain whose every call gives up after `deadline` (a macOS dialog that nobody answers): lookup gives Blocked, save Refused, clear
// false. At most one call is outstanding at a time in the whole process (every instance, every window): while it is, the others give up
// at once, so a save that came too late can never land after a newer one; it ends by itself whenever the keychain answers (a timed-out
// save may still take effect then, and a later read shows it). The Plugin's module is pinned (pinPluginModule) when one is made.
std::unique_ptr<Keychain> makeBoundedKeychain(std::unique_ptr<Keychain> inner, std::chrono::milliseconds deadline);

// The OS keychain: libsecret on Linux (found with dlopen, so it is no build or load dependency), Credential Manager on Windows, the login
// Keychain on macOS (bounded by a deadline). Null when the service is not there or `OTOMANCER_KEYCHAIN=off` is set (tests, headless).
// `OTOMANCER_KEYCHAIN_NAME` (Windows, macOS) replaces the credentials' or the item's name, so that a test never touches the player's own.
std::unique_ptr<Keychain> openOsKeychain();

class KeyVault {
 public:
  enum class Where { None, Keychain, File };
  struct Reading {
    bool ok = false;
    std::string text;  // empty when there are no keys
    Where where = Where::None;
  };
  struct Options {
    // Keys found in the file move into the keychain when a read finds them there and the keychain gives the same text back; the file
    // is deleted only then. (macOS: the keys.json an earlier build left. Linux moves them on the next save instead.)
    bool migrateFile = false;
  };
  // `keychain` may be null; `file` may be empty (no per-user folder), then only the keychain is used.
  KeyVault(std::unique_ptr<Keychain> keychain, std::filesystem::path file);
  KeyVault(std::unique_ptr<Keychain> keychain, std::filesystem::path file, Options options);

  // The keys object. The keychain first, then the file (keys saved while no keychain ran, or by an older run of it).
  Reading read();
  // Saves the keys object: in the keychain when it takes it (the file is then removed), else, where there is no usable keychain, in the
  // file with mode 0600. A keychain that is there and refuses is not a reason for a file. `where` says which; ok is false when
  // nothing took it, and nothing is then claimed saved.
  // Refused (ok false) while this vault's last read failed: keys that could not be read are not "no keys", and a save must not replace
  // them. A read that works, or forgetting on purpose, lifts it.
  Reading write(const std::string& text);
  // Forgets them everywhere; false while the keychain still holds them or will not say (a call that did not answer).
  bool clear();

  // The default vault: the OS keychain and `<per-user folder>/keys.json`.
  static KeyVault openDefault();

 private:
  Reading readNow();
  bool writeFile(const std::string& text);
  bool readFailed_ = false;
  std::unique_ptr<Keychain> keychain_;
  std::filesystem::path file_;
  Options options_;
};

}  // namespace otomancer
