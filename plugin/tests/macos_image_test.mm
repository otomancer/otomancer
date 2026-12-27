// A Reference image in the Plugin's real window on macOS (docs/plugin-window.md, Images on macOS): the helper process and its WKWebView panel
// over a window of the test's own, a stand-in endpoint on 127.0.0.1 in place of a provider, and the real instance behind it (the Library on disk).
// Everything a person does with the mouse and the keyboard is made as events of the helper's own process (the test build's hook,
// plugin/src/gui/helper_macos.mm), so no accessibility permission is needed and no other program is touched. What it shows:
//   - a Prompt and an image attached with the page's file picker give Variations, with the file dialog (the helper's own open panel) above the host's
//     window and key, open for longer than the host waits for a silent helper, Cancel leaving the composer as it was, and the activation going back
//     to the host (the choice of the file is the one thing not made through the dialog: its panel is a process of the system's);
//   - the prepared image (upright, 768 px, no metadata), the thumbnail in the composer, in the record and in the thread;
//   - HEIC: attached, or the message;
//   - paste (Cmd+V) of text and of an image, and a drag over the page, which the page cancels.
// What it cannot show: a DAW, a real provider, a real drag from Finder, a real keyboard, a real person's eyes on the dialog. The evidence file says
// for each step how it was done.
// Without a window server the test is skipped (77) unless OTOMANCER_REQUIRE_MACOS_WINDOW is set, as it is in CI: there it fails. The clipboard is
// changed (and emptied at the end) only in CI or with OTOMANCER_IMAGE_TEST=1.
#import <Cocoa/Cocoa.h>

#include <signal.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cctype>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <optional>
#include <sstream>
#include <string>
#include <thread>
#include <vector>

#include "check.h"
#include "choc/text/choc_JSON.h"
#include "stand_in.h"
#include "test_host.h"

using testhost::Host;
using namespace standin;
using Clock = std::chrono::steady_clock;
namespace fs = std::filesystem;

namespace {

const char* const kKey = "sk-stand-in-KEY-7788";
fs::path gState;
std::string gEvidence;
int gProbe = 0;

void note(const std::string& line) {
  std::fprintf(stderr, "%s\n", line.c_str());
  gEvidence += line + "\n";
}

void writeEvidence() {
  const char* dir = std::getenv("OTOMANCER_EVIDENCE_DIR");
  if (!dir || !*dir || gEvidence.empty()) return;
  std::error_code ignored;
  fs::create_directories(dir, ignored);
  std::ofstream(fs::path(dir) / "macos-image-evidence.txt") << gEvidence;
}

double nowMs() { return static_cast<double>(std::chrono::duration_cast<std::chrono::milliseconds>(Clock::now().time_since_epoch()).count()); }

// The application's own events and the instance's timer, until `done` or the time is up.
bool pump(Host& h, double seconds, const std::function<bool()>& done) {
  const auto until = Clock::now() + std::chrono::milliseconds(static_cast<int>(seconds * 1000));
  auto lastTimer = Clock::now();
  while (Clock::now() < until) {
    NSEvent* e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:[NSDate dateWithTimeIntervalSinceNow:0.01] inMode:NSDefaultRunLoopMode dequeue:YES];
    if (e) [NSApp sendEvent:e];
    if (Clock::now() - lastTimer >= std::chrono::milliseconds(16)) {
      h.fireTimer();
      lastTimer = Clock::now();
    }
    if (done()) return true;
  }
  return done();
}

std::optional<choc::value::Value> readState() {
  std::ifstream in(gState);
  std::stringstream text;
  text << in.rdbuf();
  if (text.str().empty()) return std::nullopt;
  try {
    return choc::json::parse(text.str());
  } catch (...) {
    return std::nullopt;
  }
}

// Waits for a sample of the helper's state, taken after this call, for which `condition` holds. The condition may throw (a field that is not
// there yet): that is "not yet".
bool until(Host& h, double seconds, const std::function<bool(const choc::value::Value&)>& condition) {
  const double asked = nowMs();
  return pump(h, seconds, [&] {
    const auto v = readState();
    if (!v) return false;
    try {
      return (*v)["at"].getWithDefault<double>(0) >= asked && condition(*v);
    } catch (...) {
      return false;
    }
  });
}

bool rect(const choc::value::Value& v, const char* id) { return v["page"]["rects"].hasObjectMember(id); }
bool dialogOpen(const choc::value::Value& v) { return v["dialog"].isObject(); }

// The commands and scripts the helper's hook takes (each file is written whole and renamed into place).
void toHelper(const std::string& suffix, const std::string& text) {
  const fs::path file = gState.string() + suffix, tmp = gState.string() + suffix + ".part";
  std::ofstream(tmp) << text;
  std::error_code ignored;
  fs::rename(tmp, file, ignored);
}
void command(const std::string& line) { toHelper(".cmd", line + "\n"); }

// Runs `body` in the page, which leaves its answer in window.__probe; returns that, once the helper has sampled it.
std::optional<choc::value::Value> ask(Host& h, const std::string& body) {
  const int tag = ++gProbe;
  toHelper(".js", "(() => { try { const r = (() => { " + body + " })(); window.__probe = Object.assign({ tag: " + std::to_string(tag) + " }, r); } catch (e) { window.__probe = { tag: " +
                      std::to_string(tag) + ", error: String(e) }; } })()");
  std::optional<choc::value::Value> out;
  until(h, 20, [&](const choc::value::Value& v) {
    if (!v["page"]["probe"].isObject() || v["page"]["probe"]["tag"].getWithDefault<int64_t>(0) != tag) return false;
    out = v["page"]["probe"];
    return true;
  });
  return out;
}

// What a canvas of the page shows: its size and the colour near the top and the bottom.
std::string canvasScript(const char* testid) {
  return std::string("const root = document.querySelector('[data-testid=\"") + testid +
         "\"]'); const cv = root && (root.tagName === 'CANVAS' ? root : root.querySelector('canvas')); if (!cv) return { found: false }; "
         "const g = cv.getContext('2d'); const px = (fx, fy) => Array.from(g.getImageData(Math.floor(cv.width * fx), Math.floor(cv.height * fy), 1, 1).data); "
         "return { found: true, w: cv.width, h: cv.height, top: px(0.5, 0.2), bottom: px(0.5, 0.8) };";
}

bool redAbove(const choc::value::Value& p) {
  if (!p.hasObjectMember("found") || !p["found"].getWithDefault<bool>(false)) return false;
  const auto t = p["top"], b = p["bottom"];
  return t[0].getWithDefault<int64_t>(0) > 150 && t[2].getWithDefault<int64_t>(0) < 90 && b[2].getWithDefault<int64_t>(0) > 150 && b[0].getWithDefault<int64_t>(0) < 90;
}

NSWindow* makeWindow(NSRect frame) {
  NSWindow* w = [[NSWindow alloc] initWithContentRect:frame
                                            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskResizable | NSWindowStyleMaskClosable
                                              backing:NSBackingStoreBuffered
                                                defer:NO];
  [w setReleasedWhenClosed:NO];
  return w;
}

bool processExists(int pid) { return pid > 0 && (kill(pid, 0) == 0 || errno == EPERM); }

int indexOf(const choc::value::Value& v, int window) {
  const auto order = v["order"];
  for (uint32_t i = 0; i < order.size(); ++i)
    if (order[i].getWithDefault<int64_t>(0) == window) return static_cast<int>(i);
  return -1;
}

// The segments of a JPEG before its image data, as "APPn (length: first bytes)", for the evidence: what WebKit's encoder writes besides the image.
std::string segmentsOf(const std::string& b) {
  std::string out;
  size_t at = 2;
  while (at + 4 <= b.size() && static_cast<uint8_t>(b[at]) == 0xFF) {
    const uint8_t marker = static_cast<uint8_t>(b[at + 1]);
    if (marker == 0xDA) break;  // the image data
    const size_t len = static_cast<uint8_t>(b[at + 2]) << 8 | static_cast<uint8_t>(b[at + 3]);
    std::string head;
    for (size_t i = at + 4; i < at + 2 + len && i < b.size() && head.size() < 16; ++i) head += std::isprint(static_cast<unsigned char>(b[i])) ? b[i] : '.';
    char name[16];
    std::snprintf(name, sizeof name, marker >= 0xE0 && marker <= 0xEF ? "APP%d" : marker == 0xFE ? "COM" : "0x%02X", marker >= 0xE0 && marker <= 0xEF ? marker - 0xE0 : marker);
    out += std::string(name) + " (" + std::to_string(len) + ": " + head + ") ";
    at += 2 + len;
  }
  return out;
}

// What a JPEG carries besides the image, read from its segments: the tags of its Exif block (IFD0 and the Exif IFD it points to) and the resource
// ids of its Photoshop block. A re-encoding from pixels carries nothing of the photo, but WebKit's encoder on macOS (ImageIO) writes blocks of its
// own, of structure only: the test lists them, and allows only the tags that say nothing about the photo.
struct Carried {
  std::vector<int> exifTags, resources;
  size_t iptcBytes = 0;  // the size of the IPTC resource (0x0404), which would hold a caption, a place or a name
};
Carried carriedBy(const std::string& b) {
  Carried c;
  auto u8 = [&](size_t i) -> uint32_t { return i < b.size() ? static_cast<uint8_t>(b[i]) : 0; };
  size_t at = 2;
  while (at + 4 <= b.size() && u8(at) == 0xFF) {
    const uint32_t marker = u8(at + 1);
    if (marker == 0xDA) break;
    const size_t len = u8(at + 2) << 8 | u8(at + 3), body = at + 4, end = at + 2 + len;
    if (marker == 0xE1 && b.compare(body, 6, std::string("Exif\0\0", 6)) == 0) {
      const size_t t = body + 6;
      const bool big = u8(t) == 'M';
      auto r16 = [&](size_t o) { return big ? u8(t + o) << 8 | u8(t + o + 1) : u8(t + o + 1) << 8 | u8(t + o); };
      auto r32 = [&](size_t o) { return big ? r16(o) << 16 | r16(o + 2) : r16(o + 2) << 16 | r16(o); };
      std::function<void(size_t, int)> ifd = [&](size_t off, int depth) {
        if (depth > 2 || t + off + 2 > end) return;
        const size_t n = r16(off);
        for (size_t i = 0; i < n && t + off + 2 + 12 * (i + 1) <= end; ++i) {
          const int tag = static_cast<int>(r16(off + 2 + 12 * i));
          c.exifTags.push_back(tag);
          if (tag == 0x8769 || tag == 0x8825) ifd(r32(off + 2 + 12 * i + 8), depth + 1);
        }
      };
      ifd(r32(4), 0);
    }
    if (marker == 0xED && b.compare(body, 14, std::string("Photoshop 3.0\0", 14)) == 0) {
      size_t p = body + 14;
      while (p + 12 <= end && b.compare(p, 4, "8BIM") == 0) {
        const int id = static_cast<int>(u8(p + 4) << 8 | u8(p + 5));
        c.resources.push_back(id);
        size_t skip = 1 + u8(p + 6);
        if (skip % 2) ++skip;
        const size_t size = u8(p + 6 + skip) << 24 | u8(p + 7 + skip) << 16 | u8(p + 8 + skip) << 8 | u8(p + 9 + skip);
        if (id == 0x0404) c.iptcBytes += size;
        p += 6 + skip + 4 + size + (size & 1);
      }
    }
    at += 2 + len;
  }
  return c;
}

// Whether those are only what says nothing about the photo: no GPS block (tag 0x8825) and none of the tags that name a camera, a time or a place.
bool onlyStructure(const Carried& c) {
  for (int tag : c.exifTags)
    if (tag != 0x8769 && tag != 0xA001 && tag != 0xA002 && tag != 0xA003 && tag != 0x0112 && tag != 0x011A && tag != 0x011B && tag != 0x0128) return false;
  // The resolution, and the IPTC record (0x0404) with its digest (0x0425): the encoder writes them empty, and an IPTC record with anything in it is not.
  for (int id : c.resources)
    if (id != 0x03ED && id != 0x0404 && id != 0x0425) return false;
  return c.iptcBytes == 0;
}
std::string listOf(const std::vector<int>& v) {
  std::string out = "[";
  char buffer[16];
  for (int x : v) {
    std::snprintf(buffer, sizeof buffer, " 0x%04X", x);
    out += buffer;
  }
  return out + " ]";
}

std::string runCapture(const std::string& command) {
  std::string out;
  if (FILE* p = popen((command + " 2>&1").c_str(), "r")) {
    char buffer[512];
    while (std::fgets(buffer, sizeof buffer, p)) out += buffer;
    pclose(p);
  }
  return out;
}

}  // namespace

int main() {
  const char* requireVar = std::getenv("OTOMANCER_REQUIRE_MACOS_WINDOW");
  const bool required = requireVar && *requireVar;
  const char* imageVar = std::getenv("OTOMANCER_IMAGE_TEST");
  const bool clipboardAllowed = required || (imageVar && *imageVar);
  if (!std::getenv("OTOMANCER_UI_HELPER")) {
    std::fprintf(stderr, "macos_image_test: OTOMANCER_UI_HELPER is not set\n");
    return 2;
  }
  signal(SIGPIPE, SIG_IGN);
  int failuresAtExit = 0;
  @autoreleasepool {
    [NSApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
    [NSApp finishLaunching];  // not activated: a Plugin host may never be the active application
    if ([[NSScreen screens] count] == 0) {
      std::fprintf(stderr, "macos_image_test: no screen (no window server in this session)\n");
      return required ? 1 : 77;
    }

    // Never the developer's own folders, log, keys or webview data: a folder of this test's own is HOME.
    const fs::path root = fs::temp_directory_path() / ("otomancer_macos_image_test_" + std::to_string(getpid()));
    std::error_code ignored;
    fs::remove_all(root, ignored);
    fs::create_directories(root / "home");
    setenv("HOME", (root / "home").c_str(), 1);
    setenv("OTOMANCER_LOG_DIR", (root / "log").c_str(), 1);
    setenv("OTOMANCER_KEYCHAIN", "off", 1);
    setenv("OTOMANCER_HELPER_HANG_SECONDS", "3", 1);  // a helper silent for 3 s is ended: a dialog open for longer must not be taken for one
    gState = root / "state.json";
    std::atexit(writeEvidence);
    setenv("OTOMANCER_GUI_TEST", gState.c_str(), 1);
    const fs::path folder = root / "home" / "Library" / "Application Support" / "Otomancer";
    fs::create_directories(folder);
    const fs::path entries = folder / "Library" / "entries", generations = folder / "Library" / "generations";

    // The answers in the fixed shape, which the OpenAI-compatible adapter takes.
    const fs::path fixtures = fs::path(__FILE__).parent_path().parent_path().parent_path() / "web/test/fixtures";
    const fs::path mine = fs::path(__FILE__).parent_path() / "fixtures";
    const std::string fresh = slurp(fixtures / "glass-rain.fixed.json"), refined = slurp(fixtures / "darker-rain.fixed.refinement.json");
    CHECK(!fresh.empty() && !refined.empty());
    const std::string imaged = "{\"imageReading\":\"Red on the top half, blue below.\"," + fresh.substr(fresh.find('{') + 1);
    StandIn endpoint(fresh, refined, imaged);
    const std::string origin = "http://127.0.0.1:" + std::to_string(endpoint.port());
    const std::string id = "endpoint:stand-in";
    std::ofstream(folder / "settings.json") << "{\"version\":1,\"provider\":\"" << id << "\",\"models\":{\"" << id << "\":\"stand-in-model\"},\"endpoints\":[{\"id\":\"" << id
                                            << "\",\"preset\":\"custom\",\"name\":\"Stand-in\",\"baseUrl\":\"" << origin << "/v1\"}]}";
    const fs::path keysFile = folder / "keys.json";
    std::ofstream(keysFile) << "{\"version\":1,\"keys\":{\"" << id << "@" << origin << "\":\"" << kKey << "\"}}";
    chmod(keysFile.c_str(), 0600);

    // Where the player's files are: 1600 x 800 with Exif orientation 6 and a GPS position; red on its left half, blue on its right.
    const fs::path photo = root / "home" / "gps-rotated.jpg", redOverBlue = root / "home" / "red-over-blue.png";
    fs::copy_file(mine / "gps-rotated.jpg", photo);
    fs::copy_file(mine / "red-over-blue.png", redOverBlue);
    const std::string original = slurp(photo);
    CHECK(original.find("Exif") != std::string::npos && jpegFacts(original).width == 1600 && jpegFacts(original).metadata);

    Host h;
    CHECK(h.ok());
    const clap_plugin_gui* gui = h.guiExt();
    CHECK(gui != nullptr);
    if (!gui) return 1;
    NSWindow* host = makeWindow(NSMakeRect(300, 300, 960, 600));
    CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_COCOA, false));
    uint32_t w = 0, hgt = 0;
    CHECK(gui->get_size(h.plugin(), &w, &hgt));
    [host setContentSize:NSMakeSize(w, hgt)];
    clap_window parent = {};
    parent.api = CLAP_WINDOW_API_COCOA;
    parent.cocoa = (__bridge void*)[host contentView];
    CHECK(gui->set_parent(h.plugin(), &parent));
    [host makeKeyAndOrderFront:nil];
    CHECK(gui->show(h.plugin()));

    CHECK(until(h, 90, [](const choc::value::Value& v) { return v["panelVisible"].getWithDefault<bool>(false) && v["page"]["mounted"].getWithDefault<bool>(false); }));
    const auto first = readState();
    if (!first) return 1;
    const int pid = static_cast<int>((*first)["pid"].getWithDefault<int64_t>(0));
    const std::string agent = std::string((*first)["page"]["ua"].getWithDefault<std::string>(""));
    note("the page's user agent in this WKWebView: " + agent);
    CHECK(agent.find("(Macintosh;") != std::string::npos && agent.find("AppleWebKit/") != std::string::npos && agent.find("Safari/") == std::string::npos);
    auto bail = [&] {
      note("stopping at the first failure; the checks that follow depend on it");
      gui->destroy(h.plugin());
      if (clipboardAllowed) [[NSPasteboard generalPasteboard] clearContents];
      fs::remove_all(root, ignored);
      return g_failures ? 1 : 0;
    };
    auto clickOn = [&](const char* testid) {
      const bool there = until(h, 20, [&](const choc::value::Value& v) { return rect(v, testid); });
      CHECK(there);
      if (!there) return false;
      command(std::string("click ") + testid);
      pump(h, 1, [] { return false; });
      return true;
    };
    auto openSheet = [&] {
      CHECK(clickOn("view-perform"));
      if (!until(h, 3, [](const choc::value::Value& v) { return rect(v, "prompt-composer"); })) CHECK(clickOn("prompt-bar"));
    };
    auto setPrompt = [&](const char* text) {
      const auto r = ask(h, std::string("const t = document.querySelector('[data-testid=\"prompt-composer\"]'); t.value = ") + choc::json::getEscapedQuotedString(text) +
                                "; t.dispatchEvent(new Event('input', { bubbles: true })); return { value: t.value };");
      CHECK(r.has_value());
    };

    // 1. A Prompt, generated from the window: a Generation from the macOS window has never run, so what would stop an image one (the webview
    // reaching 127.0.0.1 from its own origin, CORS, the key found in the per-user folder) is told apart from what the image does.
    note("[1] a text Generation from the window");
    openSheet();
    setPrompt("glassy rain");
    CHECK(clickOn("generate"));
    CHECK(pump(h, 90, [&] { return recordsWith(entries, "origin", "variation") == 1 && recordsWith(generations, "text", "glassy rain") == 1; }));
    {
      const auto posts = endpoint.posts();
      CHECK(posts.size() == 1);
      if (posts.empty()) return bail();
      CHECK(posts[0].authorization == std::string("Bearer ") + kKey);
      CHECK(posts[0].body.find("glassy rain") != std::string::npos);
      note("the stand-in saw an Origin of: " + posts[0].origin);
    }
    if (g_failures) return bail();

    // 2. The file picker. The attach button is clicked with a real mouse event (so the page has a user gesture, which WebKit asks of a file input),
    // the page asks the helper for a file, and the helper opens its own open panel.
    note("[2] the file dialog");
    openSheet();
    CHECK(until(h, 20, [](const choc::value::Value& v) { return rect(v, "image-attach"); }));
    // A DAW is the active application when its user clicks in a plug-in's window: the test's host is made one, as far as the session lets it, so
    // that what the dialog does with the activation (taking it, giving it back) is what a person would see.
    [NSApp activateIgnoringOtherApps:YES];
    [host makeKeyAndOrderFront:nil];
    pump(h, 3, [] { return [NSApp isActive]; });
    const bool hostActive = [NSApp isActive];
    note(std::string("the host (this test) is the active application before the dialog: ") + (hostActive ? "yes" : "no, the session did not let it be: the dialog's keys and the activation are not checked"));
    const auto hostLevel = static_cast<int>([host level]);
    const int hostWindow = static_cast<int>([host windowNumber]);
    CHECK(clickOn("image-attach"));
    CHECK(until(h, 20, [](const choc::value::Value& v) { return dialogOpen(v); }));
    {
      const auto v = readState();
      CHECK(v && dialogOpen(*v));
      if (!v || !dialogOpen(*v)) return bail();
      const auto d = (*v)["dialog"];
      note("the dialog as the system has it: " + choc::json::toString((*v)["dialog"]) + "; helper active: " + ((*v)["appActive"].getWithDefault<bool>(false) ? "yes" : "no"));
      CHECK(d["visible"].getWithDefault<bool>(false));
      CHECK(d["level"].getWithDefault<int64_t>(0) >= hostLevel);
      // In front of the host's window in the order of the screen.
      const int dialogAt = indexOf(*v, static_cast<int>(d["window"].getWithDefault<int64_t>(0))), hostAt = indexOf(*v, hostWindow);
      note("screen order: dialog at " + std::to_string(dialogAt) + ", host window at " + std::to_string(hostAt) + ", the whole order " + choc::json::toString((*v)["order"]));
      CHECK(dialogAt >= 0 && hostAt >= 0 && dialogAt < hostAt);
      // It takes the keys, which is what lets a person type a path in it.
      const bool key = until(h, 10, [](const choc::value::Value& s) { return s["dialog"].isObject() && s["dialog"]["key"].getWithDefault<bool>(false); });
      const auto after = readState();
      note(std::string("the dialog is the key window: ") + (key ? "yes" : "no") + "; the helper is the active application: " +
           (after && (*after)["appActive"].getWithDefault<bool>(false) ? "yes" : "no"));
      if (hostActive) CHECK(key);
    }
    // Open for longer than the Plugin waits for a silent helper (3 s here): the helper goes on answering, and the Plugin does not end it.
    {
      pump(h, 8, [&] { return false; });
      const double asked = nowMs();
      const bool still = until(h, 5, [&](const choc::value::Value& v) { return dialogOpen(v) && v["at"].getWithDefault<double>(0) > asked; });
      CHECK(still);
      CHECK(processExists(pid));
      const auto v = readState();
      CHECK(v && (*v)["pid"].getWithDefault<int64_t>(0) == pid);
      note("the dialog stayed open 13 s with a hang limit of 3 s; the helper is still the same process (pid " + std::to_string(pid) + ")");
    }
    // Cancel: nothing attached, the composer as it was.
    command("dialog-cancel");
    CHECK(until(h, 15, [](const choc::value::Value& v) { return !dialogOpen(v) && v["lastDialog"].getWithDefault<std::string>("") == "cancelled"; }));
    CHECK(until(h, 5, [](const choc::value::Value& v) { return rect(v, "image-attach") && !rect(v, "image-thumbnail") && !rect(v, "image-error"); }));
    // The photo. A person chooses it in the dialog; here the dialog is the system's open panel, which runs in a process of its own (the system's
    // open and save panel service), so keys made in this process never reach it, and with no accessibility permission none can be sent from outside.
    // So the dialog is shown, checked and cancelled above, and the file is given to the page by the helper as the dialog's answer (NOT chosen in it).
    CHECK(clickOn("image-attach"));
    CHECK(until(h, 20, [](const choc::value::Value& v) { return dialogOpen(v); }));
    command("dialog-give " + photo.string());
    CHECK(until(h, 15, [](const choc::value::Value& v) { return !dialogOpen(v); }));
    note("the photo was given to the page as the dialog's answer (not chosen in the dialog: that needs a person)");
    CHECK(until(h, 30, [](const choc::value::Value& v) { return rect(v, "image-thumbnail") || rect(v, "image-error"); }));
    CHECK(until(h, 5, [](const choc::value::Value& v) { return rect(v, "image-thumbnail") && rect(v, "image-disclosure") && !rect(v, "image-error"); }));
    {
      const auto p = ask(h, canvasScript("image-thumbnail"));
      CHECK(p.has_value());
      if (p) {
        note("the composer's preview: " + choc::json::toString(*p));
        CHECK(redAbove(*p));  // upright: the left (red) half of the photo, turned by its Exif orientation, is on top
      }
    }
    // The activation is back where it was: the dialog is gone, and the host is the active application again.
    CHECK(until(h, 5, [](const choc::value::Value& v) { return !dialogOpen(v); }));
    {
      const bool back = pump(h, 10, [] { return [NSApp isActive]; });
      note(std::string("after the dialog the host is the active application: ") + (back ? "yes" : "no"));
      if (hostActive) CHECK(back);
    }
    CHECK(rect(*readState(), "image-thumbnail"));
    if (!rect(*readState(), "image-thumbnail")) return bail();

    // 3. An image alone gives a Variation; what was sent is the prepared copy, with no metadata; the record has the thumbnail.
    note("[3] an image alone");
    setPrompt("");
    CHECK(clickOn("generate"));
    CHECK(pump(h, 90, [&] { return endpoint.posts().size() == 2 && !thumbnailsOfImageOnlyRecords(generations).empty(); }));
    CHECK(pump(h, 10, [&] { return recordsWith(entries, "origin", "variation") == 2; }));
    {
      const auto posts = endpoint.posts();
      CHECK(posts.size() == 2);
      if (posts.size() == 2) {
        const std::string sentJpeg = imageOfRequest(posts[1].body);
        const JpegFacts sent = jpegFacts(sentJpeg);
        note("the request carried a JPEG of " + std::to_string(sent.width) + " x " + std::to_string(sent.height) + ", " + std::to_string(sentJpeg.size()) + " bytes, metadata segment: " + (sent.metadata ? "yes" : "no"));
        note("the segments of that JPEG: " + segmentsOf(sentJpeg));
        CHECK(sent.jpeg);
        CHECK(sent.width == 384 && sent.height == 768);
        // WebKit's encoder (ImageIO) writes segments of its own, listed above; what must not be there is anything of the photo: no GPS block, no camera, time or place.
        CHECK(posts[1].body.find("imageReading") != std::string::npos);
        {
          const Carried c = carriedBy(sentJpeg);
          note("what it carries: Exif tags " + listOf(c.exifTags) + ", Photoshop resources " + listOf(c.resources));
          CHECK(sentJpeg.find("GPS") == std::string::npos && onlyStructure(c));
        }
      }
    }
    {
      const auto thumbs = thumbnailsOfImageOnlyRecords(generations);
      CHECK(thumbs.size() == 1);
      if (thumbs.size() == 1) {
        const JpegFacts t = jpegFacts(thumbs[0]);
        note("the segments of the thumbnail in the record: " + segmentsOf(thumbs[0]));
        CHECK(t.jpeg && t.height == 256 && t.width == 128);
        CHECK(thumbs[0].find("GPS") == std::string::npos && onlyStructure(carriedBy(thumbs[0])));
        CHECK(filesWith(entries, "/9j/") == 0);
        CHECK(filesWith(generations, "/9j/") == 1);
      }
    }
    // The thread shows the thumbnail of the turn.
    CHECK(clickOn("view-generate"));
    CHECK(until(h, 20, [](const choc::value::Value& v) { return rect(v, "turn-thumbnail"); }));
    {
      const auto p = ask(h, canvasScript("turn-thumbnail"));
      CHECK(p.has_value());
      if (p) {
        note("the thread's thumbnail: " + choc::json::toString(*p));
        CHECK(redAbove(*p));
      }
    }
    CHECK(clickOn("view-perform"));
    // No key, and no original or prepared copy of the image, in anything the Plugin or the webview wrote under the folder of this test.
    CHECK(filesWith(entries, kKey) == 0 && filesWith(generations, kKey) == 0);

    // 4. HEIC. A real one, made by the system on this machine, which the system itself reads; and the one the Windows test uses, which no decoder checked.
    note("[4] HEIC");
    const fs::path heic = root / "home" / "photo.heic";
    const std::string made = runCapture("sips -s format heic '" + photo.string() + "' --out '" + heic.string() + "'");
    const std::string width = fs::exists(heic) ? runCapture("sips -g pixelWidth '" + heic.string() + "'") : "";
    const bool realHeic = fs::exists(heic) && width.find("pixelWidth: 1600") != std::string::npos;
    note(std::string("a HEIC made with sips and read back by sips: ") + (realHeic ? "yes, 1600 px wide" : "NO: " + made + width));
    auto pickByGiving = [&](const fs::path& file) {
      openSheet();
      CHECK(clickOn("image-attach"));
      CHECK(until(h, 20, [](const choc::value::Value& v) { return dialogOpen(v); }));
      command("dialog-give " + file.string());
      CHECK(until(h, 15, [](const choc::value::Value& v) { return !dialogOpen(v); }));
    };
    auto removeImage = [&] {
      if (until(h, 2, [](const choc::value::Value& v) { return rect(v, "image-remove"); })) {
        command("click image-remove");
        CHECK(until(h, 10, [](const choc::value::Value& v) { return !rect(v, "image-thumbnail"); }));
      }
    };
    std::vector<std::pair<std::string, fs::path>> heics;
    if (realHeic) heics.push_back({"a HEIC made by the system", heic});
    fs::copy_file(mine / "tiny.heic", root / "home" / "tiny.heic");
    heics.push_back({"tests/fixtures/tiny.heic (hand-written boxes, never checked by a decoder)", root / "home" / "tiny.heic"});
    for (const auto& [what, file] : heics) {
      removeImage();
      pickByGiving(file);
      CHECK(until(h, 30, [](const choc::value::Value& v) { return rect(v, "image-thumbnail") || rect(v, "image-error"); }));
      const auto v = readState();
      const bool attached = v && rect(*v, "image-thumbnail"), message = v && rect(*v, "image-error");
      std::string text;
      if (message) {
        const auto p = ask(h, "return { text: document.querySelector('[data-testid=\"image-error\"]').textContent };");
        if (p) text = std::string((*p)["text"].getWithDefault<std::string>(""));
      }
      note(what + ": " + (attached ? "attached (the webview read it)" : message ? "message: \"" + text + "\"" : "neither a thumbnail nor a message"));
      CHECK(attached || (message && text == "This browser cannot read that file as an image."));
      // a real HEIC from the system is what a phone's photo is: the webview is expected to read it, and the evidence says if it did not
      if (realHeic && file == heic && !attached) note("note: a HEIC the system wrote was not read by this webview");
    }
    removeImage();

    // 5. Paste. First text, then an image; the clipboard is the test's own for the time (CI, or OTOMANCER_IMAGE_TEST=1).
    note("[5] paste");
    if (!clipboardAllowed) {
      note("not run: the clipboard is changed only in CI or with OTOMANCER_IMAGE_TEST=1");
    } else {
      openSheet();
      setPrompt("");
      // What the page's paste event is given, for the evidence.
      ask(h, "window.__pastes = []; document.addEventListener('paste', (e) => { const c = e.clipboardData; window.__pastes.push({ files: c.files.length, types: Array.from(c.types), "
             "items: Array.from(c.items).map((i) => i.kind + ':' + i.type) }); }, true); return {};");
      CHECK(clickOn("prompt-composer"));  // the text field takes the focus, and the panel the keys
      CHECK(until(h, 15, [](const choc::value::Value& v) { return v["key"].getWithDefault<bool>(false); }));
      NSPasteboard* pb = [NSPasteboard generalPasteboard];
      [pb clearContents];
      [pb setString:@"pasted words" forType:NSPasteboardTypeString];
      command("key c 9 v");
      bool text = false;
      for (int i = 0; i < 20 && !text; ++i) {
        pump(h, 0.5, [] { return false; });
        const auto r = ask(h, "return { value: document.querySelector('[data-testid=\"prompt-composer\"]').value };");
        text = r && std::string((*r)["value"].getWithDefault<std::string>("")).find("pasted words") != std::string::npos;
      }
      note(std::string("Cmd+V with text on the clipboard puts it in the Prompt: ") + (text ? "yes" : "NO"));
      CHECK(text);
      setPrompt("");
      // The image: a PNG on the clipboard, as a screenshot leaves it.
      NSData* png = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:redOverBlue.c_str()]];
      CHECK(png != nil);
      [pb clearContents];
      [pb setData:png forType:NSPasteboardTypePNG];
      CHECK(clickOn("prompt-composer"));
      command("key c 9 v");
      const bool attached = until(h, 30, [](const choc::value::Value& v) { return rect(v, "image-thumbnail"); });
      const auto pastes = ask(h, "return { pastes: JSON.stringify(window.__pastes) };");
      note("what the page's paste events were given: " + (pastes ? std::string((*pastes)["pastes"].getWithDefault<std::string>("")) : std::string("?")));
      note(std::string("Cmd+V with an image on the clipboard attaches it: ") + (attached ? "yes" : "NO"));
      CHECK(attached);
      if (attached) {
        const auto p = ask(h, canvasScript("image-thumbnail"));
        CHECK(p.has_value() && redAbove(*p));
        // Text and an image together (a cell copied from a document): text only.
        removeImage();
      }
      [pb clearContents];
    }

    // 6. Drops are cancelled. A real drag from Finder cannot be made here, so this claims only what it does: a dragover of the page, with files, is cancelled
    // by the page (nothing would navigate), and the page is still the app.
    note("[6] a drag over the page");
    {
      const auto r = ask(h, "const t = document.querySelector('[data-testid=\"image-attach\"]') || document.body; const dt = new DataTransfer(); "
                            "const over = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }); t.dispatchEvent(over); "
                            "const drop = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }); t.dispatchEvent(drop); "
                            "return { overCancelled: over.defaultPrevented, dropCancelled: drop.defaultPrevented };");
      CHECK(r.has_value());
      if (r) {
        note("a synthetic dragover and drop on the page: cancelled " + choc::json::toString(*r));
        CHECK((*r)["overCancelled"].getWithDefault<bool>(false) && (*r)["dropCancelled"].getWithDefault<bool>(false));
      }
      CHECK(until(h, 5, [](const choc::value::Value& v) { return rect(v, "image-attach") && !rect(v, "image-thumbnail"); }));
    }

    // The window's log says what happened; the helper was never ended as a stuck one.
    {
      std::ifstream l(root / "log" / "ui.log");
      std::stringstream t;
      t << l.rdbuf();
      CHECK(t.str().find("it is stuck, and is ended") == std::string::npos);
      CHECK(t.str().find("a file dialog is opened") != std::string::npos);
      CHECK(t.str().find("the file dialog is closed: cancelled") != std::string::npos);
      note("ui.log:\n" + t.str());
    }
    gui->destroy(h.plugin());
    CHECK(pump(h, 10, [&] { return !processExists(pid); }));
    if (clipboardAllowed) [[NSPasteboard generalPasteboard] clearContents];
    fs::remove_all(root, ignored);
    failuresAtExit = g_failures;
  }
  if (failuresAtExit) {
    std::fprintf(stderr, "%d check(s) failed\n", failuresAtExit);
    return 1;
  }
  std::puts("macos image test passed");
  return 0;
}
