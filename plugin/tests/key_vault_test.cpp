// Where the provider keys live (docs/privacy.md, Plugin): the keychain where there is one, a private file where there is none.
// Linux has a keychain (libsecret), Windows has Credential Manager, and a key is never written to a file on Windows.
// Nothing here touches the player's own keychain: on Linux the keychain is a fake, and the one real-keychain test only checks that a
// library that is not there is reported as no keychain; on Windows the real Credential Manager is used under a name of the test's own
// (OTOMANCER_KEYCHAIN_NAME), deleted before and after, and the test with no keychain at all (OTOMANCER_KEYCHAIN=off) writes nothing.
#if defined(_WIN32)
#include <process.h>
#include <stdlib.h>
#define NOMINMAX
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wincred.h>

#include <atomic>
#include <filesystem>
#include <functional>
#include <string>
#include <thread>

#include "check.h"
#include "key_vault.h"
#include "library_folder.h"

static bool anyFileUnder(const std::filesystem::path& dir) {
  bool any = false;
  std::error_code ec;
  if (std::filesystem::exists(dir, ec))
    for (const auto& entry : std::filesystem::recursive_directory_iterator(dir, ec)) any = any || entry.is_regular_file();
  return any;
}

// The credential of the test's own name, as Credential Manager holds it.
static bool credentialExists(const std::wstring& target) {
  PCREDENTIALW found = nullptr;
  if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &found)) return false;
  CredFree(found);
  return true;
}

// Credential Manager takes at most CRED_MAX_CREDENTIAL_BLOB_SIZE (2560) bytes a credential: a keys object longer than that is kept over
// several, found whole again by another vault (another instance, or the DAW after a restart), never in a file, and forgetting removes all.
static void testKeysLongerThanACredentialAreKeptInCredentialManagerAndNeverInAFile(const std::filesystem::path& dir) {
  namespace fs = std::filesystem;
  const std::wstring name = L"OtomancerTest/keys-" + std::to_wstring(_getpid()) + L"-" + std::to_wstring(GetTickCount64());
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN_NAME", name.c_str());
  _putenv_s("OTOMANCER_KEYCHAIN", "");  // the real one, under the test's name
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN", nullptr);
  {
    otomancer::KeyVault vault = otomancer::KeyVault::openDefault();
    vault.clear();  // nothing of an earlier run of this name
    std::string keys = "{\"version\":1,\"keys\":{\"openai\":\"sk-1\",\"compatible\":\"";
    keys.append(7000, 'k');
    keys += "\"}}";
    const otomancer::KeyVault::Reading saved = vault.write(keys);
    CHECK(saved.ok && saved.where == otomancer::KeyVault::Where::Keychain);
    CHECK(credentialExists(name + L"/0") && credentialExists(name + L"/1") && credentialExists(name + L"/2") && credentialExists(name + L"/3"));  // the head and three pieces
    CHECK(!anyFileUnder(dir));  // never in a file
    otomancer::KeyVault other = otomancer::KeyVault::openDefault();  // another instance, or the next run of the DAW
    const otomancer::KeyVault::Reading read = other.read();
    CHECK(read.ok && read.where == otomancer::KeyVault::Where::Keychain && read.text == keys);
    const std::string shorter = "{\"version\":1,\"keys\":{\"openai\":\"sk-2\"}}";
    CHECK(other.write(shorter).ok);
    CHECK(credentialExists(name + L"/0") && credentialExists(name + L"/101") && !credentialExists(name + L"/1") && !credentialExists(name + L"/102"));  // the head, one piece, nothing of the longer one
    CHECK(vault.read().text == shorter);
    // Two instances (or two DAWs) saving and reading at once: every read is one of the saves, whole (the named mutex serializes them).
    const std::string a = "{\"keys\":{\"openai\":\"" + std::string(6000, 'a') + "\"}}", b = "{\"keys\":{\"openai\":\"" + std::string(5000, 'b') + "\"}}";
    std::atomic<int> torn{0}, failed{0};
    auto saver = [&](const std::string& text) {
      otomancer::KeyVault mine = otomancer::KeyVault::openDefault();
      for (int i = 0; i < 12; ++i)
        if (!mine.write(text).ok) ++failed;
    };
    std::thread t1(saver, std::cref(a)), t2(saver, std::cref(b));
    otomancer::KeyVault reader = otomancer::KeyVault::openDefault();
    for (int i = 0; i < 24; ++i) {
      const std::string seen = reader.read().text;
      if (seen != a && seen != b && seen != shorter) ++torn;
    }
    t1.join();
    t2.join();
    CHECK(torn == 0 && failed == 0);
    const std::string last = reader.read().text;
    CHECK(last == a || last == b);
    CHECK(vault.clear());
    CHECK(!credentialExists(name + L"/0") && !credentialExists(name + L"/101") && !credentialExists(name + L"/1"));
    CHECK(vault.read().ok && vault.read().text.empty());
  }
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN_NAME", nullptr);
  _putenv_s("OTOMANCER_KEYCHAIN", "off");
}

// A name that is set and cannot be used must not fall back to the real one: a save then fails, and nothing of the player's own is touched.
static void testANameThatCannotBeUsedFailsClosedAndNeverUsesTheRealName() {
  _putenv_s("OTOMANCER_KEYCHAIN", "");
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN", nullptr);
  for (const std::wstring& bad : {std::wstring(), std::wstring(300, L'n')}) {
    SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN_NAME", bad.c_str());
    otomancer::KeyVault vault = otomancer::KeyVault::openDefault();
    CHECK(!vault.write("{\"keys\":{\"openai\":\"sk-1\"}}").ok);
    CHECK(!credentialExists(L"Otomancer/keys/0"));  // the real name was not used
    CHECK(vault.read().text.empty());
  }
  SetEnvironmentVariableW(L"OTOMANCER_KEYCHAIN_NAME", nullptr);
  _putenv_s("OTOMANCER_KEYCHAIN", "off");
}

// With no keychain (switched off, as the tests and headless machines run), the keys a player types are kept in the window until it
// closes, and never in a plain file in the per-user folder (docs/privacy.md, Plugin).
int main() {
  namespace fs = std::filesystem;
  const fs::path dir = fs::temp_directory_path() / ("otomancer_key_vault_test_" + std::to_string(_getpid()));
  fs::remove_all(dir);
  _putenv_s("APPDATA", dir.string().c_str());
  _putenv_s("OTOMANCER_KEYCHAIN", "off");
  otomancer::KeyVault vault = otomancer::KeyVault::openDefault();
  const otomancer::KeyVault::Reading before = vault.read();
  CHECK(before.ok && before.text.empty());  // nothing saved, and nothing wrong
  const otomancer::KeyVault::Reading saved = vault.write("{\"keys\":{\"openai\":\"sk-1\"}}");
  CHECK(!saved.ok);  // not saved: the window says so
  CHECK(saved.where == otomancer::KeyVault::Where::None);
  CHECK(!anyFileUnder(dir));  // not even a temporary one
  CHECK(vault.clear());
  testKeysLongerThanACredentialAreKeptInCredentialManagerAndNeverInAFile(dir);
  testANameThatCannotBeUsedFailsClosedAndNeverUsesTheRealName();
  std::error_code ec;
  fs::remove_all(dir, ec);
  // A per-user folder with letters outside the ANSI code page (a user name) is found whole, not through a narrow string.
  const fs::path unicode = fs::temp_directory_path() / (L"otomancer_\u00dcn\u00efc\u00f6de_\u65e5\u672c_" + std::to_wstring(_getpid()));
  SetEnvironmentVariableW(L"APPDATA", unicode.c_str());
  CHECK(otomancer::userDataFolder() == unicode / "Otomancer");
  if (g_failures != 0) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ok");
  return 0;
}
#elif !defined(__linux__)

int main() { return 0; }
#else
#include <sys/stat.h>
#include <unistd.h>

#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>

#include "check.h"
#include "key_vault.h"

namespace fs = std::filesystem;
using otomancer::Keychain;
using otomancer::KeyVault;

namespace {
fs::path freshFolder(const char* name) {
  const fs::path dir = fs::temp_directory_path() / (std::string("otomancer_key_vault_test_") + std::to_string(getpid())) / name;
  fs::remove_all(dir);
  return dir;
}
std::string slurp(const fs::path& file) {
  std::ifstream in(file);
  std::ostringstream text;
  text << in.rdbuf();
  return text.str();
}

// A keychain in memory. `running` false is a machine with no keyring service: every call fails as "unavailable".
struct FakeKeychain : Keychain {
  bool running = true;
  bool has = false;
  std::string secret;
  Status lookup(std::string& out) override {
    if (!running) return Status::Unavailable;
    if (!has) return Status::Missing;
    out = secret;
    return Status::Found;
  }
  bool store(const std::string& s) override {
    if (!running) return false;
    has = true;
    secret = s;
    return true;
  }
  bool clear() override {
    if (!running) return false;
    has = false;
    secret.clear();
    return true;
  }
};
// Lets a test look at the fake the vault owns.
struct Shared : Keychain {
  explicit Shared(FakeKeychain* inner) : inner_(inner) {}
  Status lookup(std::string& out) override { return inner_->lookup(out); }
  bool store(const std::string& s) override { return inner_->store(s); }
  bool clear() override { return inner_->clear(); }
  FakeKeychain* inner_;
};
}  // namespace

static void testAKeyGoesToTheKeychainAndNotToAFile() {
  const fs::path dir = freshFolder("keychain");
  FakeKeychain chain;
  KeyVault vault(std::make_unique<Shared>(&chain), dir / "keys.json");
  CHECK(vault.read().ok && vault.read().text.empty() && vault.read().where == KeyVault::Where::None);
  const auto saved = vault.write("{\"version\":1,\"keys\":{\"openai\":\"sk-1\"}}");
  CHECK(saved.ok && saved.where == KeyVault::Where::Keychain);
  CHECK(chain.has && chain.secret.find("sk-1") != std::string::npos);
  CHECK(!fs::exists(dir / "keys.json"));  // nothing on disk
  const auto again = vault.read();
  CHECK(again.ok && again.where == KeyVault::Where::Keychain && again.text.find("sk-1") != std::string::npos);
}

static void testWithNoKeyringTheKeysAreInAFileOnlyTheUserCanRead() {
  const fs::path dir = freshFolder("file");
  FakeKeychain chain;
  chain.running = false;
  {
    KeyVault vault(std::make_unique<Shared>(&chain), dir / "keys.json");
    const auto saved = vault.write("{\"version\":1,\"keys\":{\"gemini\":\"AIza-2\"}}");
    CHECK(saved.ok && saved.where == KeyVault::Where::File);
  }
  struct stat st {};
  CHECK(::stat((dir / "keys.json").c_str(), &st) == 0);
  CHECK((st.st_mode & 0777) == 0600);  // readable and writable by the user alone
  // A new vault (a restarted DAW) finds them.
  KeyVault restarted(std::make_unique<Shared>(&chain), dir / "keys.json");
  const auto found = restarted.read();
  CHECK(found.ok && found.where == KeyVault::Where::File && found.text.find("AIza-2") != std::string::npos);
  // A file that was group-readable (made by hand, or by an older run) is closed again when the keys are saved.
  ::chmod((dir / "keys.json").c_str(), 0644);
  CHECK(restarted.write("{\"version\":1,\"keys\":{\"gemini\":\"AIza-3\"}}").ok);
  CHECK(::stat((dir / "keys.json").c_str(), &st) == 0 && (st.st_mode & 0777) == 0600);
}

static void testAKeychainThatAppearsTakesTheKeysOverFromTheFile() {
  const fs::path dir = freshFolder("move");
  FakeKeychain chain;
  chain.running = false;
  KeyVault vault(std::make_unique<Shared>(&chain), dir / "keys.json");
  CHECK(vault.write("{\"version\":1,\"keys\":{\"openai\":\"sk-old\"}}").where == KeyVault::Where::File);
  chain.running = true;  // the keyring is started later
  CHECK(vault.read().where == KeyVault::Where::File && vault.read().text.find("sk-old") != std::string::npos);
  CHECK(vault.write("{\"version\":1,\"keys\":{\"openai\":\"sk-new\"}}").where == KeyVault::Where::Keychain);
  CHECK(!fs::exists(dir / "keys.json"));  // the plain file does not outlive the move
  CHECK(vault.read().text.find("sk-new") != std::string::npos);
}

static void testNewerKeysInTheFileBeatAnOlderSecretAKeychainWouldNotLetGo() {
  const fs::path dir = freshFolder("stale");
  FakeKeychain chain;
  KeyVault vault(std::make_unique<Shared>(&chain), dir / "keys.json");
  CHECK(vault.write("{\"keys\":{\"a\":\"old\"}}").where == KeyVault::Where::Keychain);
  chain.running = false;  // a locked keyring: the next save goes to the file, and the old secret cannot be cleared
  CHECK(vault.write("{\"keys\":{\"a\":\"new\"}}").where == KeyVault::Where::File);
  chain.running = true;
  const auto r = vault.read();
  CHECK(r.ok && r.text.find("new") != std::string::npos && r.where == KeyVault::Where::File);
}

static void testForgettingClearsBothPlaces() {
  const fs::path dir = freshFolder("clear");
  FakeKeychain chain;
  KeyVault vault(std::make_unique<Shared>(&chain), dir / "keys.json");
  CHECK(vault.write("{\"keys\":{\"a\":\"b\"}}").ok);
  chain.running = false;
  CHECK(vault.write("{\"keys\":{\"a\":\"c\"}}").where == KeyVault::Where::File);  // now one in each place is possible
  chain.running = true;
  chain.has = true;
  chain.secret = "{\"keys\":{\"a\":\"stale\"}}";
  CHECK(vault.clear());
  CHECK(!chain.has && !fs::exists(dir / "keys.json"));
  CHECK(vault.read().ok && vault.read().text.empty());
}

static void testNothingSavedIsNotClaimedSaved() {
  FakeKeychain chain;
  chain.running = false;
  KeyVault noFolder(std::make_unique<Shared>(&chain), fs::path());  // no keychain and no per-user folder
  CHECK(!noFolder.write("{\"keys\":{}}").ok);
  const fs::path dir = freshFolder("blocked");
  fs::create_directories(dir);
  { std::ofstream(dir / "keys.json" ) << ""; }
  fs::remove(dir / "keys.json");
  fs::create_directories(dir / "keys.json");  // a folder where the file should go
  KeyVault blocked(nullptr, dir / "keys.json");
  CHECK(!blocked.write("{\"keys\":{}}").ok);
}

static void testALibraryThatIsNotThereIsNoKeychain() {
  ::setenv("OTOMANCER_KEYCHAIN", "off", 1);
  CHECK(otomancer::openOsKeychain() == nullptr);  // the switch for tests and headless runs
  ::unsetenv("OTOMANCER_KEYCHAIN");
}

// The real libsecret path, against a session bus that does not exist (so no real keyring can be reached): it is found and called, and
// reports no keychain. Where libsecret is not installed the keychain is simply absent, which is the same answer.
static void testTheRealKeychainWithNoServiceIsUnavailableAndTouchesNothing() {
  const fs::path dir = freshFolder("nobus");
  fs::create_directories(dir);
  ::setenv("DBUS_SESSION_BUS_ADDRESS", ("unix:path=" + (dir / "no-bus").string()).c_str(), 1);
  ::setenv("XDG_RUNTIME_DIR", dir.c_str(), 1);
  ::unsetenv("OTOMANCER_KEYCHAIN");
  auto chain = otomancer::openOsKeychain();
  std::puts(chain ? "libsecret found: its calls were made against a bus that does not exist" : "libsecret not found: no keychain, as on a machine without it");
  if (chain) {
    std::string secret;
    CHECK(chain->lookup(secret) == Keychain::Status::Unavailable);
    CHECK(!chain->store("{\"keys\":{}}"));
    KeyVault vault(std::move(chain), dir / "keys.json");  // the vault then falls back to the file
    CHECK(vault.write("{\"keys\":{\"openai\":\"sk-9\"}}").where == KeyVault::Where::File);
    CHECK(vault.read().where == KeyVault::Where::File);
  }
  ::setenv("OTOMANCER_KEYCHAIN", "off", 1);
}

int main() {
  testAKeyGoesToTheKeychainAndNotToAFile();
  testWithNoKeyringTheKeysAreInAFileOnlyTheUserCanRead();
  testAKeychainThatAppearsTakesTheKeysOverFromTheFile();
  testNewerKeysInTheFileBeatAnOlderSecretAKeychainWouldNotLetGo();
  testForgettingClearsBothPlaces();
  testNothingSavedIsNotClaimedSaved();
  testALibraryThatIsNotThereIsNoKeychain();
  testTheRealKeychainWithNoServiceIsUnavailableAndTouchesNothing();
  if (g_failures != 0) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ok");
  return 0;
}
#endif
