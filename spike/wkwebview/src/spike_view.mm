#include "spike_view.h"

#import <AppKit/AppKit.h>
#import <Security/Security.h>
#import <WebKit/WebKit.h>

#include <pwd.h>
#include <sys/time.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <map>
#include <cstdlib>
#include <filesystem>
#include <mutex>

#include "choc/gui/choc_WebView.h"
#include "page.h"
#include "protocol.h"

namespace wkspike {
namespace {

// Looked up once (a function-local static is initialised once, thread-safely), with the re-entrant call: the Keychain thread logs too.
std::string homeDirectory() {
  static const std::string home = [] {
    passwd pw;
    passwd* found = nullptr;
    char buffer[4096];
    if (getpwuid_r(getuid(), &pw, buffer, sizeof buffer, &found) == 0 && found) return std::string(pw.pw_dir);
    return std::string("/tmp");
  }();
  return home;
}

std::string jsonString(const std::string& s) {
  std::string out = "\"";
  for (char c : s) {
    if (c == '"' || c == '\\') { out += '\\'; out += c; }
    else if (static_cast<unsigned char>(c) < 0x20) out += ' ';
    else out += c;
  }
  return out + "\"";
}

std::string toStd(NSString* s) { return s ? std::string([s UTF8String]) : std::string(); }

// The Keychain test: a generic password under a name of the spike's own, with a fixed dummy value. "-dp" asks for the data-protection
// keychain, which an unsigned program is expected not to get (-34018, a missing entitlement).
constexpr const char* kService = "app.otomancer.spike.wkwebview-keychain-test";
constexpr const char* kAccount = "spike-test";
constexpr const char* kValue = "spike-test-value";

std::string keychain(const std::string& opWithSuffix) {
  const bool dp = opWithSuffix.size() > 3 && opWithSuffix.compare(opWithSuffix.size() - 3, 3, "-dp") == 0;
  const std::string op = dp ? opWithSuffix.substr(0, opWithSuffix.size() - 3) : opWithSuffix;
  OSStatus status = errSecParam;
  std::string value;
  @autoreleasepool {
    NSMutableDictionary* query = [NSMutableDictionary dictionary];
    query[(__bridge id)kSecClass] = (__bridge id)kSecClassGenericPassword;
    query[(__bridge id)kSecAttrService] = [NSString stringWithUTF8String:kService];
    query[(__bridge id)kSecAttrAccount] = [NSString stringWithUTF8String:kAccount];
    if (dp) query[(__bridge id)kSecUseDataProtectionKeychain] = @YES;
    NSData* data = [NSData dataWithBytes:kValue length:strlen(kValue)];
    if (op == "write") {
      NSMutableDictionary* add = [query mutableCopy];
      add[(__bridge id)kSecValueData] = data;
      status = SecItemAdd((__bridge CFDictionaryRef)add, nullptr);
      if (status == errSecDuplicateItem)
        status = SecItemUpdate((__bridge CFDictionaryRef)query, (__bridge CFDictionaryRef)@{(__bridge id)kSecValueData : data});
    } else if (op == "read") {
      NSMutableDictionary* get = [query mutableCopy];
      get[(__bridge id)kSecReturnData] = @YES;
      get[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
      CFTypeRef result = nullptr;
      status = SecItemCopyMatching((__bridge CFDictionaryRef)get, &result);
      if (status == errSecSuccess && result) {
        NSData* got = (__bridge_transfer NSData*)result;
        value.assign(static_cast<const char*>(got.bytes), got.length);
      }
    } else if (op == "delete") {
      status = SecItemDelete((__bridge CFDictionaryRef)query);
    }
  }
  std::string message;
  if (CFStringRef m = SecCopyErrorMessageString(status, nullptr)) {
    message = toStd((__bridge_transfer NSString*)m);
  }
  const std::string text = opWithSuffix + ": OSStatus " + std::to_string(static_cast<int>(status)) + " (" + message + ")" +
                           (op == "read" && status == errSecSuccess ? ", value \"" + value + "\"" : "") +
                           ", done by pid " + std::to_string(getpid()) + " (" + toStd([[NSProcessInfo processInfo] processName]) + ")";
  spikeLog("keychain " + text);
  return "{\"status\":" + std::to_string(static_cast<int>(status)) + ",\"text\":" + jsonString(text) + "}";
}

std::mutex& keychainLock() { static std::mutex m; return m; }
std::map<std::string, std::string>& keychainAnswers() { static std::map<std::string, std::string> m; return m; }

std::string osVersion() { return toStd([[NSProcessInfo processInfo] operatingSystemVersionString]); }

}  // namespace

std::string logFilePath() { return logPath(homeDirectory()); }

void spikeLog(const std::string& line) {
  static std::mutex lock;
  std::lock_guard<std::mutex> guard(lock);
  std::error_code ignored;
  std::filesystem::create_directories(logDirectory(homeDirectory()), ignored);
  if (FILE* f = std::fopen(logFilePath().c_str(), "ab")) {
    timeval tv;
    gettimeofday(&tv, nullptr);
    tm local;
    localtime_r(&tv.tv_sec, &local);
    std::fprintf(f, "%02d:%02d:%02d.%03d pid %d  %s\n", local.tm_hour, local.tm_min, local.tm_sec, static_cast<int>(tv.tv_usec / 1000),
                 static_cast<int>(getpid()), line.c_str());
    std::fclose(f);
  }
}

struct SpikeView::Impl {
  std::string model;
  int instance = 0;
  std::unique_ptr<choc::ui::WebView> view;
  std::string policy = "release", target = "parent";
  bool selftest = false;
};

SpikeView::SpikeView(std::string model, int instance) : impl_(new Impl) {
  impl_->model = std::move(model);
  impl_->instance = instance;
  impl_->selftest = std::getenv("WKSPIKE_SELFTEST") != nullptr;
  spikeLog("create model=" + impl_->model + " instance=" + std::to_string(instance) + " macOS " + osVersion() +
           (impl_->selftest ? " (selftest)" : ""));

  choc::ui::WebView::Options options;
  options.enableDebugMode = true;  // right-click > Inspect Element while checking
  options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
    if (path == "/" || path.empty()) return choc::ui::WebView::Options::Resource(std::string_view(kPage), "text/html");
    return std::nullopt;
  };
  SpikeView* self = this;
  options.webviewIsReady = [self](choc::ui::WebView& v) {
    spikeLog("webviewIsReady");
    v.bind("spikeInfo", [self](const choc::value::ValueView&) -> choc::value::Value {
      const std::string attached = self->where ? self->where() : "not attached";
      return choc::value::createString(
          "{\"model\":" + jsonString(self->impl_->model) + ",\"instance\":" + std::to_string(self->impl_->instance) +
          ",\"pid\":" + std::to_string(getpid()) + ",\"process\":" + jsonString(toStd([[NSProcessInfo processInfo] processName])) +
          ",\"os\":" + jsonString(osVersion()) + ",\"attached\":" + jsonString(attached) + ",\"log\":" + jsonString(logFilePath()) +
          ",\"selftest\":" + (self->impl_->selftest ? "true" : "false") + "}");
    });
    v.bind("spikeOption", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() == 2 && a[0].isString() && a[1].isString()) {
        const std::string p(a[0].getString()), t(a[1].getString());
        if (p != self->impl_->policy || t != self->impl_->target) spikeLog("option policy=" + p + " target=" + t);
        self->impl_->policy = p;
        self->impl_->target = t;
      }
      return {};
    });
    v.bind("spikeFocus", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() == 1 && a[0].isBool() && self->onFocus) self->onFocus(a[0].getBool());
      return {};
    });
    v.bind("spikeKey", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() == 1 && a[0].isBool() && self->onSpace) self->onSpace(a[0].getBool());
      return {};
    });
    // The page's own notes (loaded, resized, key seen): short, one line. It is never given a header or a body to send here.
    v.bind("spikeLog", [self](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() == 1 && a[0].isString()) spikeLog(cleanLogText(a[0].getString()));
      return {};
    });
    v.bind("spikeReveal", [](const choc::value::ValueView&) -> choc::value::Value {
      @autoreleasepool {
        NSURL* url = [NSURL fileURLWithPath:[NSString stringWithUTF8String:logFilePath().c_str()]];
        spikeLog("reveal in Finder");
        [[NSWorkspace sharedWorkspace] activateFileViewerSelectingURLs:@[ url ]];
      }
      return {};
    });
    // The Keychain is asked on another thread: a call that waits for a dialog nobody can see must not freeze this window (or the DAW).
    // The page asks for a ticket and polls for the answer.
    v.bind("spikeKeychainStart", [](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() != 1 || !a[0].isString()) return choc::value::createString("");
      const std::string op(a[0].getString());
      if (op != "write" && op != "read" && op != "delete" && op != "write-dp" && op != "read-dp" && op != "delete-dp")
        return choc::value::createString("");
      static std::atomic<int> counter{0};
      const std::string ticket = std::to_string(++counter);
      spikeLog("keychain " + op + ": asking (ticket " + ticket + ")");
      dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        const auto t0 = std::chrono::steady_clock::now();
        const std::string answer = keychain(op);
        const long ms = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - t0).count();
        spikeLog("keychain " + op + ": answered after " + std::to_string(ms) + " ms (ticket " + ticket + ")");
        std::lock_guard<std::mutex> guard(keychainLock());
        keychainAnswers()[ticket] = answer;
      });
      return choc::value::createString(ticket);
    });
    v.bind("spikeKeychainResult", [](const choc::value::ValueView& a) -> choc::value::Value {
      if (a.size() != 1 || !a[0].isString()) return choc::value::createString("");
      std::lock_guard<std::mutex> guard(keychainLock());
      auto it = keychainAnswers().find(std::string(a[0].getString()));
      if (it == keychainAnswers().end()) return choc::value::createString("");
      std::string answer = it->second;
      keychainAnswers().erase(it);
      return choc::value::createString(answer);
    });
  };
  impl_->view = std::make_unique<choc::ui::WebView>(options);
  spikeLog(std::string("WebView constructed, loadedOK=") + (impl_->view->loadedOK() ? "yes" : "no"));
}

SpikeView::~SpikeView() {
  spikeLog("destroy model=" + impl_->model + " instance=" + std::to_string(impl_->instance));
  impl_->view.reset();
  spikeLog("destroy: webview destroyed");
}

bool SpikeView::loadedOK() const { return impl_->view && impl_->view->loadedOK(); }
void* SpikeView::nsView() const { return impl_->view ? impl_->view->getViewHandle() : nullptr; }
std::string SpikeView::policy() const { return impl_->policy; }
std::string SpikeView::target() const { return impl_->target; }

}  // namespace wkspike
