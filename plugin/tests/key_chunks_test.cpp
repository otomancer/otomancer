// The keys object in a store of small blobs (Windows' Credential Manager takes 2560 bytes a credential): split over several, and
// found whole again, on every platform, with a store in memory in place of the real one. Nothing here touches a real keychain.
#include <map>
#include <string>

#include "check.h"
#include "key_vault.h"

using otomancer::BlobStore;
using otomancer::Keychain;

namespace {
// A blob store in memory with a small limit, so that a short secret already needs several blobs.
struct MemoryBlobs : BlobStore {
  size_t limit = 40;
  bool running = true;
  int writesLeft = -1;   // a store that gives out in the middle: this many writes work, then every write fails (-1: no limit)
  int failRemoveAt = -1; // the removal of this blob fails
  bool lockable = true;
  int locks = 0, unlocks = 0;
  std::map<unsigned, std::string> blobs;
  size_t maxBlob() const override { return limit; }
  Keychain::Status read(unsigned index, std::string& blob) override {
    if (!running) return Keychain::Status::Unavailable;
    const auto it = blobs.find(index);
    if (it == blobs.end()) return Keychain::Status::Missing;
    blob = it->second;
    return Keychain::Status::Found;
  }
  bool write(unsigned index, const std::string& blob) override {
    if (!running || blob.size() > limit || writesLeft == 0) return false;
    if (writesLeft > 0) --writesLeft;
    blobs[index] = blob;
    return true;
  }
  bool remove(unsigned index) override {
    if (!running || static_cast<int>(index) == failRemoveAt) return false;
    blobs.erase(index);
    return true;
  }
  bool lock() override {
    if (!lockable) return false;
    ++locks;
    return true;
  }
  void unlock() override { ++unlocks; }
};
// Lets a test look into the store the keychain owns.
struct SharedBlobs : BlobStore {
  explicit SharedBlobs(MemoryBlobs* inner) : inner_(inner) {}
  size_t maxBlob() const override { return inner_->maxBlob(); }
  Keychain::Status read(unsigned i, std::string& b) override { return inner_->read(i, b); }
  bool write(unsigned i, const std::string& b) override { return inner_->write(i, b); }
  bool remove(unsigned i) override { return inner_->remove(i); }
  bool lock() override { return inner_->lock(); }
  void unlock() override { inner_->unlock(); }
  MemoryBlobs* inner_;
};
std::unique_ptr<Keychain> chainOver(MemoryBlobs& store) { return otomancer::makeChunkedKeychain(std::make_unique<SharedBlobs>(&store)); }
const std::string kKeys = "{\"version\":1,\"keys\":{\"anthropic\":\"sk-ant-0123456789\",\"openai\":\"sk-proj-abcdefghij\",\"gemini\":\"AIza-\xc3\xa8\xc3\xa8\",\"openrouter\":\"sk-or-v1-0123456789abcdef0123456789abcdef\",\"compatible\":\"local-endpoint-key-0123456789\"}}";
}  // namespace

static void testASecretLongerThanABlobIsKeptWholeAndFoundAgain() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  CHECK(kKeys.size() > 3 * store.limit);
  CHECK(chain->store(kKeys));
  CHECK(store.blobs.size() > 1);
  for (const auto& blob : store.blobs) CHECK(blob.second.size() <= store.limit);
  std::string back;
  CHECK(chain->lookup(back) == Keychain::Status::Found && back == kKeys);
}

static void testNothingStoredIsMissingAndAServiceThatIsNotThereIsUnavailable() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  std::string back;
  CHECK(chain->lookup(back) == Keychain::Status::Missing);
  CHECK(chain->store(kKeys));
  store.running = false;
  CHECK(chain->lookup(back) == Keychain::Status::Unavailable);
  CHECK(!chain->store("{}"));
  CHECK(!chain->clear());
}

static void testAShorterSecretLeavesNoBlobOfTheLongerOne() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  CHECK(chain->store(kKeys));
  CHECK(chain->store("{\"keys\":{}}"));
  CHECK(store.blobs.size() == 2);  // the head and one piece: nothing of the longer one
  std::string back;
  CHECK(chain->lookup(back) == Keychain::Status::Found && back == "{\"keys\":{}}");
}

static void testClearingRemovesEveryBlob() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  CHECK(chain->store(kKeys));
  CHECK(chain->clear());
  CHECK(store.blobs.empty());
  std::string back;
  CHECK(chain->lookup(back) == Keychain::Status::Missing);
  CHECK(chain->clear());  // nothing left is fine
}

// A save that fails at any point leaves the keys that were there readable, and one that works leaves the new ones: never a mixture,
// never nothing (the old pieces are not overwritten under the old head).
static void testASaveThatFailsAnywhereLeavesThePreviousKeysReadable() {
  const std::string older = "{\"keys\":{\"openai\":\"" + std::string(100, 'a') + "\"}}";
  const std::string newer = "{\"keys\":{\"openai\":\"" + std::string(130, 'b') + "\"}}";
  for (int works = 0; works < 14; ++works) {
    MemoryBlobs store;
    auto chain = chainOver(store);
    CHECK(chain->store(older));
    store.writesLeft = works;
    const bool saved = chain->store(newer);
    store.writesLeft = -1;
    std::string back;
    CHECK(chain->lookup(back) == Keychain::Status::Found);
    CHECK(back == (saved ? newer : older));
    // and the next save, when the store works again, goes through over whatever the failure left
    CHECK(chain->store(newer));
    CHECK(chain->lookup(back) == Keychain::Status::Found && back == newer);
  }
}

static void testForgettingGoesOnPastAFailureAndSaysItFailed() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  CHECK(chain->store(kKeys));
  const size_t before = store.blobs.size();
  CHECK(before > 2);
  store.failRemoveAt = static_cast<int>(store.blobs.begin()->first);  // the head... or the first piece, whichever is first in the store
  CHECK(!chain->clear());  // a failure is reported
  CHECK(store.blobs.size() == 1);  // and everything else was removed: only the blob that would not go is left
  store.failRemoveAt = -1;
  CHECK(chain->clear());
  CHECK(store.blobs.empty());
}

static void testOneSaveOrReadAtATimeAndAStoreThatCannotBeLockedIsNotUsed() {
  MemoryBlobs store;
  auto chain = chainOver(store);
  std::string back;
  CHECK(chain->store(kKeys) && chain->lookup(back) == Keychain::Status::Found && chain->clear());
  CHECK(store.locks == 3 && store.unlocks == 3);  // each taken once and given back
  store.lockable = false;
  CHECK(!chain->store(kKeys));
  CHECK(chain->lookup(back) == Keychain::Status::Unavailable);
  CHECK(!chain->clear());
  CHECK(store.blobs.empty());  // nothing was touched
  CHECK(store.locks == 3 && store.unlocks == 3);
}

static void testABlobTheStoreCannotTakeIsNotClaimedStored() {
  MemoryBlobs store;
  store.limit = 8;  // too small for even the header: nothing can be kept
  auto chain = chainOver(store);
  CHECK(!chain->store(kKeys));
}

int main() {
  testASecretLongerThanABlobIsKeptWholeAndFoundAgain();
  testNothingStoredIsMissingAndAServiceThatIsNotThereIsUnavailable();
  testAShorterSecretLeavesNoBlobOfTheLongerOne();
  testClearingRemovesEveryBlob();
  testASaveThatFailsAnywhereLeavesThePreviousKeysReadable();
  testForgettingGoesOnPastAFailureAndSaysItFailed();
  testOneSaveOrReadAtATimeAndAStoreThatCannotBeLockedIsNotUsed();
  testABlobTheStoreCannotTakeIsNotClaimedStored();
  if (g_failures != 0) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("ok");
  return 0;
}
