// The macOS Keychain, for real (ticket #36): the Plugin's keys saved into the runner's login keychain, read back, and read by programs of
// another identity (a copy of this executable signed ad hoc under another name, which is what the next build of the Plugin is to the
// last one, and what another DAW is to this one). The one test that reaches a real keychain on macOS, so:
//   - it runs only where it is asked to: CI (OTOMANCER_REQUIRE_REAL_KEYCHAIN=1, then it fails instead of skipping when there is no
//     keychain) or a person's own OTOMANCER_REAL_KEYCHAIN_TEST=1; otherwise it is skipped (77) and touches nothing;
//   - it uses a service name of its own (OTOMANCER_TEST_KEYCHAIN_SERVICE, or one made from the process id), never the Plugin's, and
//     removes it at the end, on failure too (a scope guard, atexit, and CI's own `security delete-generic-password` after the run).
// Never on Linux or Windows: there it is an empty program.
#if !defined(__APPLE__)
int main() { return 0; }
#else
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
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
std::string g_service;

// Runs a shell command and returns what it printed (its last line is trimmed of the newline) and its exit status.
std::string run(const std::string& command, int* status = nullptr) {
  std::string out;
  if (FILE* pipe = ::popen((command + " 2>&1").c_str(), "r")) {
    char buffer[512];
    while (std::fgets(buffer, sizeof buffer, pipe)) out += buffer;
    const int code = ::pclose(pipe);
    if (status) *status = code;
  } else if (status) {
    *status = -1;
  }
  while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) out.pop_back();
  return out;
}
std::string shq(const std::string& s) { return "'" + s + "'"; }

// The independent view: the `security` tool, asked about our test service only.
bool itemExists(const std::string& service) {
  int status = 0;
  run("security find-generic-password -s " + shq(service), &status);
  return status == 0;
}
void deleteItem(const std::string& service) {
  for (int i = 0; i < 5; ++i) {
    int status = 0;
    run("security delete-generic-password -s " + shq(service), &status);
    if (status != 0) return;  // none left
  }
}
void cleanup() {
  if (!g_service.empty()) deleteItem(g_service);
}

std::string slurp(const fs::path& file) {
  std::ifstream in(file);
  std::ostringstream text;
  text << in.rdbuf();
  return text.str();
}

// What a peer (a copy of this program, run with --peer) does against the keychain of the test's service, and says in one word.
int peer(const std::string& op, const std::string& text) {
  auto chain = otomancer::openOsKeychain();
  if (!chain) {
    std::puts("nokeychain");
    return 0;
  }
  if (op == "read") {
    std::string secret;
    switch (chain->lookup(secret)) {
      case Keychain::Status::Found: std::printf("found %s\n", secret.c_str()); break;
      case Keychain::Status::Missing: std::puts("missing"); break;
      case Keychain::Status::Blocked: std::puts("blocked"); break;
      case Keychain::Status::Unavailable: std::puts("unavailable"); break;
    }
  } else if (op == "write") {
    switch (chain->save(text)) {
      case Keychain::Outcome::Saved: std::puts("saved"); break;
      case Keychain::Outcome::Refused: std::puts("refused"); break;
      case Keychain::Outcome::Unavailable: std::puts("unavailable"); break;
    }
  }
  return 0;
}

// A copy of this executable under another ad hoc identity: another build of the Plugin, or another DAW.
std::string makePeer(const fs::path& dir, const std::string& self, const std::string& name) {
  const fs::path copy = dir / name;
  fs::copy_file(self, copy, fs::copy_options::overwrite_existing);
  int status = 0;
  const std::string out = run("codesign --force --sign - --identifier " + shq("app.otomancer.test." + name) + " " + shq(copy.string()), &status);
  if (status != 0) std::fprintf(stderr, "codesign of the peer failed: %s\n", out.c_str());
  CHECK(status == 0);
  return copy.string();
}
std::string ask(const std::string& peerPath, const std::string& op, const std::string& text = "") {
  return run("OTOMANCER_KEYCHAIN_DEADLINE_MS=5000 " + shq(peerPath) + " --peer " + op + " " + shq(text));
}
}  // namespace

int main(int argc, char** argv) {
  if (argc >= 3 && std::strcmp(argv[1], "--peer") == 0) return peer(argv[2], argc >= 4 ? argv[3] : "");

  const bool required = std::getenv("OTOMANCER_REQUIRE_REAL_KEYCHAIN") != nullptr;
  if (!required && !std::getenv("OTOMANCER_REAL_KEYCHAIN_TEST")) {
    std::puts("skipped: this test uses the real login keychain; set OTOMANCER_REAL_KEYCHAIN_TEST=1 to run it");
    return 77;
  }
  const char* given = std::getenv("OTOMANCER_TEST_KEYCHAIN_SERVICE");
  g_service = given && given[0] ? given : "app.otomancer.test.keys-" + std::to_string(::getpid());
  // The Plugin's code must be asked for this service and no other: the name is how it is told apart from the player's own.
  ::setenv("OTOMANCER_KEYCHAIN_NAME", g_service.c_str(), 1);
  ::setenv("OTOMANCER_KEYCHAIN", "real", 1);
  ::setenv("OTOMANCER_KEYCHAIN_DEADLINE_MS", "8000", 1);
  struct Guard {
    ~Guard() { cleanup(); }
  } guard;
  std::atexit(cleanup);
  cleanup();  // nothing of an earlier run of this name

  const fs::path dir = fs::temp_directory_path() / ("otomancer_macos_keychain_test_" + std::to_string(::getpid()));
  fs::remove_all(dir);
  fs::create_directories(dir);
  const std::string self = argv[0][0] == '/' ? argv[0] : (fs::current_path() / argv[0]).string();
  if (argc >= 2 && std::strcmp(argv[1], "--probe") == 0) {
    // An experiment, run by hand or by a CI step of its own and never asserted: what each way of making the item's access list gives to
    // a program of another identity. It runs apart from the test because a dialog nobody answers can block the keychain for what follows.
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    const std::string probePeer = makePeer(dir, self, "peer-probe");
    ::setenv("OTOMANCER_KEYCHAIN_DEBUG", "1", 1);
    ::setenv("OTOMANCER_KEYCHAIN_NOUI", "1", 1);  // a read that would need a dialog fails at once: a pending dialog blocks what follows
    for (const int variant : {1, 3, 4, 0}) {
      ::setenv("OTOMANCER_KEYCHAIN_ACL", std::to_string(variant).c_str(), 1);
      ::setenv("OTOMANCER_KEYCHAIN_NAME", (g_service + "-v" + std::to_string(variant)).c_str(), 1);
      auto probeChain = otomancer::openOsKeychain();
      std::printf("probe variant %d: save %d\n", variant, probeChain ? static_cast<int>(probeChain->save("probe-secret")) : -1);
      std::printf("probe variant %d: another identity reads: %s\n", variant, ask(probePeer, "read").c_str());
      std::printf("probe variant %d: another identity writes: %s\n", variant, ask(probePeer, "write", "probe-2").c_str());
      std::string back;
      std::printf("probe variant %d: the maker reads afterwards: %d (0 found, 1 missing, 2 unavailable, 3 blocked)\n", variant, probeChain ? static_cast<int>(probeChain->lookup(back)) : -1);
      std::printf("probe variant %d: the maker clears: %d\n", variant, probeChain ? static_cast<int>(probeChain->clear()) : -1);
    }
    fs::remove_all(dir);
    return 0;
  }

  auto chain = otomancer::openOsKeychain();
  if (!chain) {
    std::fprintf(stderr, "no keychain: the macOS Keychain could not be opened%s\n", required ? "" : " (not CI: nothing was tested)");
    return required ? 1 : 77;
  }
  const std::string keys = "{\"version\":1,\"keys\":{\"openai\":\"sk-test-1\",\"anthropic\":\"sk-ant-test-2\"}}";
  const fs::path file = dir / "keys.json";

  // 1. A save goes into the Keychain, not into a file, and is found again by a vault that starts afresh (a restarted DAW).
  {
    KeyVault vault(otomancer::openOsKeychain(), file, KeyVault::Options{true});
    CHECK(vault.read().ok && vault.read().text.empty());
    const auto saved = vault.write(keys);
    CHECK(saved.ok && saved.where == KeyVault::Where::Keychain);
    CHECK(!fs::exists(file));
    CHECK(itemExists(g_service));  // seen by the system's own tool, not by our code
    KeyVault restarted(otomancer::openOsKeychain(), file, KeyVault::Options{true});
    const auto again = restarted.read();
    CHECK(again.ok && again.where == KeyVault::Where::Keychain && again.text == keys);
    // A change replaces the keys; the old ones are not left beside it.
    const std::string changed = "{\"version\":1,\"keys\":{\"openai\":\"sk-test-3\"}}";
    CHECK(restarted.write(changed).where == KeyVault::Where::Keychain);
    CHECK(vault.read().text == changed);
    CHECK(vault.write(keys).ok);
  }

  // 2. Two other identities (another build, another DAW) read what this one saved, with no dialog: the answer comes within the peer's own
  // deadline as "found", not "blocked". If this fails the item's access list is narrower than the Plugin means it to be.
  const std::string peerA = makePeer(dir, self, "peer-a"), peerB = makePeer(dir, self, "peer-b");
  const std::string seenByA = ask(peerA, "read");
  std::printf("peer A (another identity) read: %s\n", seenByA.c_str());
  CHECK(seenByA == "found " + keys);
  // A writes (the next build of the Plugin saving new keys), B reads, and this program reads what A wrote: no identity locks another out.
  const std::string fromA = "{\"version\":1,\"keys\":{\"gemini\":\"AIza-test-4\"}}";
  const std::string wroteA = ask(peerA, "write", fromA);
  std::printf("peer A wrote: %s\n", wroteA.c_str());
  CHECK(wroteA == "saved");
  const std::string seenByB = ask(peerB, "read");
  std::printf("peer B read what A wrote: %s\n", seenByB.c_str());
  CHECK(seenByB == "found " + fromA);
  {
    KeyVault vault(otomancer::openOsKeychain(), file, KeyVault::Options{true});
    CHECK(vault.read().text == fromA);
  }

  // 3. The keys.json of a build with no Keychain moves in on the first read, and goes only once the Keychain gave the same text back.
  {
    KeyVault vault(otomancer::openOsKeychain(), file, KeyVault::Options{true});
    CHECK(vault.clear());
    CHECK(!itemExists(g_service));
    { std::ofstream(file) << keys; }
    ::chmod(file.c_str(), 0600);
    const auto moved = vault.read();
    CHECK(moved.ok && moved.text == keys && moved.where == KeyVault::Where::Keychain);
    CHECK(!fs::exists(file) && itemExists(g_service));
    CHECK(vault.read().text == keys);
    CHECK(vault.clear());
    CHECK(!itemExists(g_service));
  }

  // 4. An item that a program made with a narrow access list (the `security` tool's: it alone is trusted) is something the user would
  // be asked about. On a runner nobody answers: the vault must give up at its deadline with a failed read, never hang, never take
  // "no keys" for an answer, and never put keys in a file instead. If the system lets this program read it, that is fine too.
  {
    int status = 0;
    run("security add-generic-password -s " + shq(g_service) + " -a keys -w 'someone-elses-secret'", &status);
    CHECK(status == 0);
    ::setenv("OTOMANCER_KEYCHAIN_DEADLINE_MS", "4000", 1);
    KeyVault vault(otomancer::openOsKeychain(), file, KeyVault::Options{true});
    const auto start = std::chrono::steady_clock::now();
    const auto read = vault.read();
    const auto took = std::chrono::steady_clock::now() - start;
    std::printf("an item with a narrow access list: read %s after %lld ms\n", read.ok ? "answered" : "gave up", static_cast<long long>(std::chrono::duration_cast<std::chrono::milliseconds>(took).count()));
    CHECK(took < std::chrono::seconds(30));
    CHECK(!read.ok || read.text == "someone-elses-secret");
    if (!read.ok) {
      const auto write = vault.write(keys);
      CHECK(!write.ok && !fs::exists(file));  // refused, or still waiting: not a plain file
    }
  }

  fs::remove_all(dir);
  if (g_failures != 0) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ok");
  return 0;
}
#endif
