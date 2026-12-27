// Generation in the Plugin's real window (docs/plugin-window.md, Generation): the helper process and its WebKitGTK webview on a virtual
// X display, with a stand-in endpoint on 127.0.0.1 in place of a provider. A Prompt typed with X key events makes a Variation that is a
// Library entry on disk and the Patch of the instance, with the key found in the per-user folder; a Refinement completes and sends the
// Patch it starts from; a window closed in the middle of a Generation ends its call and shows the turn as interrupted when it opens again.
// What it cannot show: a real provider, a real keyring, a DAW (docs/plugin-window.md, What is verified). No network beyond 127.0.0.1.
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>

#include <atomic>
#include <mutex>

#include "gui_support.h"
#include "stand_in.h"

using namespace gui;
using namespace standin;

namespace {

#define STAGE(name) std::fprintf(stderr, "[%4ld s] %s\n", static_cast<long>(std::chrono::duration_cast<std::chrono::seconds>(Clock::now() - gStart).count()), name)
const Clock::time_point gStart = Clock::now();
const char* const kKey = "sk-stand-in-KEY-7788";

// Typing as a player does: key events for plain lowercase letters and spaces, which go to the page's text field.
void typeText(Host& h, Display* d, const char* text) {
  for (const char* c = text; *c; ++c) {
    pressKey(d, *c == ' ' ? XK_space : XStringToKeysym(std::string(1, *c).c_str()));
    pump(h, 1, [] { return false; });  // a key at a time: the webview sees each
  }
}

bool visible(Host& h, const std::string& layoutFile, const char* id) {
  const auto s = sample(h, layoutFile);
  return s && (*s)["rects"].hasObjectMember(id);
}

}  // namespace

int main() {
  if (!std::getenv("OTOMANCER_UI_HELPER")) {
    std::fprintf(stderr, "gui_generation_test: OTOMANCER_UI_HELPER is not set\n");
    return 2;
  }
  XServer server;
  if (!server.start()) {
    std::fprintf(stderr, "gui_generation_test: skipped: no Xvfb, and no display to nest Xephyr in\n");
    return kSkip;
  }
  setenv("DISPLAY", server.display.c_str(), 1);
  unsetenv("WAYLAND_DISPLAY");
  Display* d = XOpenDisplay(server.display.c_str());
  if (!d) return 2;
  XSetErrorHandler(ignoreXErrors);

  // Everything the Plugin and its webview write or reach goes to a folder of this test (home, XDG folders, a session bus with nothing
  // on it, no keychain), never to the developer's own data or keyring.
  const std::filesystem::path root = std::filesystem::temp_directory_path() / ("otomancer_gui_generation_" + std::to_string(getpid()));
  const std::filesystem::path dataHome = isolate(root);
  const std::filesystem::path folder = dataHome / "Otomancer";
  std::filesystem::create_directories(folder);
  const std::string layoutFile = (dataHome / "layout.json").string();
  setenv("OTOMANCER_GUI_TEST", layoutFile.c_str(), 1);

  // The answers in the fixed shape, which the OpenAI-compatible adapter takes (web/test/fixtures, made from glass-rain.arrays.json).
  const std::filesystem::path fixtures = std::filesystem::path(__FILE__).parent_path().parent_path().parent_path() / "web/test/fixtures";
  const std::string fresh = slurp(fixtures / "glass-rain.fixed.json"), refined = slurp(fixtures / "darker-rain.fixed.refinement.json");
  CHECK(!fresh.empty() && !refined.empty());
  // The same Variation with the Image reading first, as the schema of an image request asks.
  const std::string imaged = "{\"imageReading\":\"Red on the top half, blue below.\"," + fresh.substr(fresh.find('{') + 1);
  StandIn endpoint(fresh, refined, imaged);
  const std::string origin = "http://127.0.0.1:" + std::to_string(endpoint.port());
  // The settings and the key as a user who had set up an OpenAI-compatible endpoint would have them.
  const std::string id = "endpoint:stand-in";
  std::ofstream(folder / "settings.json") << "{\"version\":1,\"provider\":\"" << id << "\",\"models\":{\"" << id << "\":\"stand-in-model\"},\"endpoints\":[{\"id\":\"" << id
                                          << "\",\"preset\":\"custom\",\"name\":\"Stand-in\",\"baseUrl\":\"" << origin << "/v1\"}]}";
  const std::filesystem::path keysFile = folder / "keys.json";
  std::ofstream(keysFile) << "{\"version\":1,\"keys\":{\"" << id << "@" << origin << "\":\"" << kKey << "\"}}";
  chmod(keysFile.c_str(), 0600);

  // The photo the player picks: 1600 x 800, Exif orientation 6 (to be turned upright) and a GPS position; red on its left half, blue on its right.
  const std::filesystem::path photo = root / "home" / "gps-rotated.jpg";
  std::filesystem::copy_file(std::filesystem::path(__FILE__).parent_path() / "fixtures" / "gps-rotated.jpg", photo);
  const std::filesystem::path pastePng = root / "home" / "red-over-blue.png";
  std::filesystem::copy_file(std::filesystem::path(__FILE__).parent_path() / "fixtures" / "red-over-blue.png", pastePng);
  const std::string original = slurp(photo);
  CHECK(original.find("Exif") != std::string::npos && jpegFacts(original).width == 1600 && jpegFacts(original).metadata);

  Host h;
  size_t count = 0;
  const otomancer::FactoryPreset* presets = otomancer::factoryPresets(&count);
  CHECK(h.loadPreset(presets[3].loadKey));
  const std::string startName = nameOf(h.instrument()->patchJson(0));
  const clap_plugin_gui* gui = h.guiExt();
  if (!gui) return 1;
  clap_window parent = {};
  parent.api = CLAP_WINDOW_API_X11;
  std::vector<Window> windows;
  auto openWindow = [&] {
    CHECK(gui->create(h.plugin(), CLAP_WINDOW_API_X11, false));
    windows.push_back(makeWindow(d));
    parent.x11 = windows.back();
    CHECK(gui->set_parent(h.plugin(), &parent));
    CHECK(gui->set_size(h.plugin(), kWidth, kHeight));
    CHECK(gui->show(h.plugin()));
  };
  auto clickOn = [&](const char* testid) {
    const auto at = where(h, d, layoutFile, testid);
    CHECK(at.has_value());
    if (at) click(d, *at);
    pump(h, 1, [] { return false; });
    return at.has_value();
  };
  // Opens the Prompt sheet if it is not open, and types `text` in the composer.
  auto typePrompt = [&](const char* text) {
    if (!visible(h, layoutFile, "prompt-composer")) clickOn("prompt-bar");
    if (!clickOn("prompt-composer")) return false;
    typeText(h, d, text);
    return true;
  };

  // The file picker, as a player uses it: the attach button opens GTK's own file dialog in the helper process (a window of its own, no
  // window manager here, so the test gives it the keyboard), Ctrl+L, the path, Enter. Returns whether the dialog appeared and went away.
  auto pickImage = [&](const std::filesystem::path& file) {
    const std::vector<Window> before = topLevels(d);
    if (!clickOn("image-attach")) return false;
    pump(h, 3, [] { return false; });
    const auto dialog = newDialog(h, d, before, 15);
    CHECK(dialog.has_value());
    if (!dialog) return false;
    STAGE("dialog open");
    saveShot(screen(d), "file-dialog");
    XSetInputFocus(d, *dialog, RevertToPointerRoot, CurrentTime);
    XFlush(d);
    pump(h, 1, [] { return false; });
    pressWith(d, XK_Control_L, XK_l);
    pump(h, 1, [] { return false; });
    typeKeys(h, d, file.string());
    // GTK's chooser checks a typed location asynchronously (is it a file, may it be opened) and ignores Enter until that has answered:
    // the Open button is still insensitive and the list empty. On a slow machine (a CI runner) the answer comes after the last key,
    // so one Enter sent at once is lost and the dialog stays. A player would look and press Enter again; so does the test, every
    // few seconds, as long as the dialog is there. (The Gtk-CRITICAL WIDGET_REALIZED_FOR_EVENT the helper prints while
    // typing, with no window manager, also appears in passing runs: it is noise, not the cause.)
    pump(h, 2, [] { return false; });
    saveShot(screen(d), "file-dialog-typed");
    bool gone = false;
    int enters = 0;
    for (; enters < 5 && !gone; ++enters) {
      pressKey(d, XK_Return);
      gone = pump(h, 5, [&] {
        XWindowAttributes a;
        return !XGetWindowAttributes(d, *dialog, &a) || a.map_state != IsViewable;
      });
      if (!gone) saveShot(screen(d), "file-dialog-after-enter");
    }
    if (enters > 1) std::fprintf(stderr, "file dialog: Enter needed %d times (the first ones came before the chooser accepted the path)\n", enters);
    STAGE("enter");
    CHECK(gone);
    return gone;
  };

  // A failed check ends the run here, at the next stage or at the step everything after depends on: the steps that follow would only
  // wait out their own timeouts on a window that is not where they expect it, and the run would end at ctest's limit, not here.
  auto bail = [&] {
    std::fprintf(stderr, "stopping at the first failure; the checks that follow depend on it\n");
    gui->destroy(h.plugin());
    for (Window w : windows) XDestroyWindow(d, w);
    XCloseDisplay(d);
    std::filesystem::remove_all(root);
    return finish();
  };

  // The Prompt sheet of Perform mode, open.
  auto openSheet = [&] {
    CHECK(clickOn("view-perform"));
    if (!visible(h, layoutFile, "prompt-composer")) CHECK(clickOn("prompt-bar"));
  };

  openWindow();
  pump(h, 8, [] { return false; });
  const std::filesystem::path entries = folder / "Library" / "entries", generations = folder / "Library" / "generations";

  STAGE("text gen");
  // A Prompt typed in the window gives a Variation: the call carries the key found in the folder, the Variation is a Library entry on
  // disk with a Generation record, and it is the instance's Patch.
  CHECK(typePrompt("glassy rain"));
  saveShot(screen(d), "typed");
  CHECK(clickOn("generate"));
  pump(h, 5, [] { return false; });
  saveShot(screen(d), "sent");
  CHECK(pump(h, 60, [&] { return recordsWith(entries, "origin", "variation") == 1 && recordsWith(generations, "text", "glassy rain") == 1; }));
  const auto posts = endpoint.posts();
  CHECK(posts.size() == 1);
  if (posts.empty()) {
    gui->destroy(h.plugin());
    std::filesystem::remove_all(root);
    return finish();
  }
  CHECK(posts[0].path == "/v1/chat/completions");
  CHECK(posts[0].authorization == std::string("Bearer ") + kKey);
  CHECK(posts[0].body.find("glassy rain") != std::string::npos);
  CHECK(posts[0].body.find("stand-in-model") != std::string::npos);
  CHECK(pump(h, 10, [&] { return nameOf(h.instrument()->patchJson(0)) == "Glass Rain"; }));
  CHECK(startName != "Glass Rain");
  saveShot(screen(d), "generated");
  // No key in a file the page or the Library wrote, nor in the webview's storage and cache (everything under the test's folder but the key file).
  CHECK(filesWith(entries, kKey) == 0 && filesWith(generations, kKey) == 0 && !anywhereExceptKeys(root, kKey));

  if (g_failures) return bail();
  STAGE("refine");
  // A Refinement completes: the call carries the Patch it starts from and the new instruction, and its Generation is recorded.
  CHECK(clickOn("mode-refine"));
  CHECK(typePrompt("make it darker"));
  CHECK(clickOn("generate"));
  CHECK(pump(h, 60, [&] { return recordsWith(generations, "text", "make it darker") == 1; }));
  CHECK(pump(h, 10, [&] { return nameOf(h.instrument()->patchJson(0)) == "Darker Rain"; }));
  const auto both = endpoint.posts();
  CHECK(both.size() == 2);
  if (both.size() == 2) {
    CHECK(both[1].body.find("make it darker") != std::string::npos);
    CHECK(both[1].body.find("Glass Rain") != std::string::npos);
  }
  saveShot(screen(d), "refined");


  if (g_failures) return bail();
  STAGE("image");
  // An image chosen with the file picker: the page prepares it in WebKitGTK (upright, at most 768 px, flattened, JPEG, no metadata), the
  // composer shows it with its disclosure, and an image alone gives Variations. The original never goes anywhere.
  openSheet();
  CHECK(clickOn("mode-new"));
  if (!pickImage(photo)) return bail();
  CHECK(where(h, d, layoutFile, "image-thumbnail").has_value());
  CHECK(where(h, d, layoutFile, "image-disclosure").has_value());
  CHECK(!where(h, d, layoutFile, "image-error").has_value());
  {
    // The preview is the prepared copy drawn on a canvas: upright, so the red half of the photo is on top and the blue below.
    const auto top = where(h, d, layoutFile, "image-thumbnail", 0.2), bottom = where(h, d, layoutFile, "image-thumbnail", 0.8);
    const auto shot = screen(d);
    saveShot(shot, "image-attached");
    CHECK(top && bottom && !shot.empty());
    if (top && bottom && !shot.empty()) {
      const uint32_t a = shot[static_cast<size_t>(top->y) * kWidth + static_cast<size_t>(top->x)], b = shot[static_cast<size_t>(bottom->y) * kWidth + static_cast<size_t>(bottom->x)];
      CHECK((a >> 16 & 255) > 150 && (a & 255) < 90);   // red
      CHECK((b & 255) > 150 && (b >> 16 & 255) < 90);   // blue
    }
  }
  if (g_failures) return bail();
  STAGE("generate image");
  CHECK(clickOn("generate"));
  CHECK(pump(h, 60, [&] { return endpoint.posts().size() == 3 && !thumbnailsOfImageOnlyRecords(generations).empty(); }));
  CHECK(pump(h, 10, [&] { return recordsWith(entries, "origin", "variation") == 3; }));
  const auto imagePosts = endpoint.posts();
  CHECK(imagePosts.size() == 3);
  if (imagePosts.size() == 3) {
    const JpegFacts sent = jpegFacts(imageOfRequest(imagePosts[2].body));
    CHECK(sent.jpeg);
    CHECK(sent.width == 384 && sent.height == 768);  // turned upright, long side 768, not cropped or enlarged
    CHECK(!sent.metadata);                           // no Exif, XMP or comment segment: the GPS block did not survive
    CHECK(imagePosts[2].body.find("Exif") == std::string::npos && imagePosts[2].body.find("imageReading") != std::string::npos);
  }
  // The live turn in the thread, in Generate mode: scrolled into view, its thumbnail (the 256 px copy, upright) shows red above blue.
  if (g_failures) return bail();
  STAGE("thread");
  CHECK(clickOn("view-generate"));
  {
    std::optional<Point> at;
    for (int i = 0; i < 20; ++i) {
      at = where(h, d, layoutFile, "turn-thumbnail", 0.2);
      if (at && at->y > 0 && at->y < static_cast<int>(kHeight) - 300) break;
      wheel(d, {400, 500}, 5);
      pump(h, 1, [] { return false; });
    }
    pump(h, 2, [] { return false; });  // the scroll has settled
    const auto layout = sample(h, layoutFile, "turn-thumbnail");
    CHECK(layout.has_value());
    if (layout) {
      // The thumbnail is the first thing in its box (which may be wider than it): a few pixels in from the left, high and low.
      const auto r = (*layout)["rects"]["turn-thumbnail"];
      const double scale = (*layout)["scale"].getWithDefault<double>(1);
      const Point o = originOf(d, *layout);
      // Down the column, the first red pixel comes before the first blue one (the box may hold more than the canvas).
      const auto shot = screen(d);
      saveShot(shot, "image-in-thread");
      const int x = o.x + static_cast<int>((r[0].getWithDefault<double>(0) + 8) * scale);
      const int y0 = o.y + static_cast<int>(r[1].getWithDefault<double>(0) * scale), y1 = y0 + static_cast<int>(r[3].getWithDefault<double>(0) * scale);
      int firstRed = -1, firstBlue = -1;
      for (int y = std::max(0, y0); y < std::min(y1, static_cast<int>(kHeight)) && x >= 0 && x < static_cast<int>(kWidth); ++y) {
        const uint32_t v = shot[static_cast<size_t>(y) * kWidth + static_cast<size_t>(x)];
        if (firstRed < 0 && (v >> 16 & 255) > 150 && (v & 255) < 90) firstRed = y;
        if (firstBlue < 0 && (v & 255) > 150 && (v >> 16 & 255) < 90) firstBlue = y;
      }
      CHECK(firstRed >= 0 && firstBlue > firstRed);
    }
    wheel(d, {400, 500}, -60);  // back to the top: the mode switch is there
    pump(h, 2, [] { return false; });
  }
  CHECK(clickOn("view-perform"));
  const auto thumbs = thumbnailsOfImageOnlyRecords(generations);
  CHECK(thumbs.size() == 1);
  if (thumbs.size() == 1) {
    const JpegFacts t = jpegFacts(thumbs[0]);
    CHECK(t.jpeg && !t.metadata && t.height == 256 && t.width == 128);
    // The thumbnail is in the record and nowhere else: not in the Variation's entry, and the prepared copy is in no file of the Library.
    CHECK(filesWith(entries, "/9j/") == 0);
    CHECK(filesWith(generations, "/9j/") == 1);
    // Another instance of the Plugin reads the same folder and gets the record with its thumbnail.
    Host other;
    other.uiBridge()->fromUi("{\"t\":\"hello\"}");
    other.uiBridge()->fromUi("{\"t\":\"library\",\"op\":\"getAll\",\"id\":1,\"store\":\"generations\"}");
    size_t seen = 0;
    for (const std::string& line : other.uiBridge()->poll()) {
      if (line.find("\"libraryResult\"") == std::string::npos) continue;
      const auto v = choc::json::parse(line);
      for (uint32_t i = 0; i < v["items"].size(); ++i)
        if (v["items"][i].hasObjectMember("thumbnail") && decode64(std::string(v["items"][i]["thumbnail"].getString())) == thumbs[0]) ++seen;
    }
    CHECK(seen == 1);
  }
  // Library files hold no key, no original and no prepared copy of the image.
  CHECK(!anywhereExceptKeys(root, kKey));

  // Paste and drag and drop, with real selections and XDND messages from the test (FileOffer, gui_support.h). Neither works in this
  // webview, so the Plugin does not offer them (docs/plugin-window.md, Images):
  // - an image on the clipboard (as image/png, and as image/jpeg) is never read: the webview asks only for text targets;
  // - a file dragged over the window is accepted and read by the webview as a link, which would navigate the webview to the file and
  //   replace the app (seen with the page's own drop handling off); the Plugin's page cancels drops, and nothing is attached, typed
  //   into the Prompt or navigated to.
  if (g_failures) return bail();
  STAGE("paste");
  openSheet();
  CHECK(clickOn("mode-new"));
  for (const auto& [file, type] : {std::pair<std::filesystem::path, const char*>{pastePng, "image/png"}, {photo, "image/jpeg"}}) {
    FileOffer offer(d, file, type);
    offer.copyToClipboard();
    CHECK(clickOn("prompt-composer"));
    pressWith(d, XK_Control_L, XK_v);
    pump(h, 6, [&] { offer.service(); return false; });
    std::string asked;
    for (const std::string& a : offer.asked) asked += a + " ";
    std::fprintf(stderr, "paste %s: the webview asked for: %s\n", type, asked.c_str());
    CHECK(!offer.served);                                      // the image itself was never requested
    CHECK(!visible(h, layoutFile, "image-thumbnail"));         // so nothing is attached
  }
  if (g_failures) return bail();
  STAGE("drop");
  for (const char* where_ : {"image-attach", "prompt-composer"}) {
    const auto over = where(h, d, layoutFile, where_);
    CHECK(over.has_value());
    if (!over) continue;
    FileOffer dragged(d, photo);
    const bool dropped = dragged.dragTo(h, *over);
    std::fprintf(stderr, "drop on %s: accepted=%d finished=%d read as a link=%d\n", where_, dragged.accepted, dropped, dragged.served);
    pump(h, 3, [&] { dragged.service(); return false; });
    saveShot(screen(d), "dropped");
    CHECK(!visible(h, layoutFile, "image-thumbnail"));         // nothing is attached
    CHECK(visible(h, layoutFile, "image-attach"));             // and the app is still the page: the webview did not navigate to the file
  }

  if (g_failures) return bail();
  STAGE("interrupt");
  // The window closed in the middle of a Generation: the call ends with it, and the next window shows the turn as interrupted.
  endpoint.hold(true);
  openSheet();
  CHECK(clickOn("mode-new"));
  CHECK(typePrompt("stormy night"));
  saveShot(screen(d), "storm-typed");
  CHECK(clickOn("generate"));
  CHECK(pump(h, 30, [&] { return endpoint.posts().size() == 4; }));
  pump(h, 2, [] { return false; });  // the page tells the instance a Generation runs, and the timer carries it
  const size_t recorded = filesWith(generations, "");
  gui->destroy(h.plugin());
  for (Window w : windows) XDestroyWindow(d, w);
  windows.clear();
  const auto hangUp = Clock::now() + std::chrono::seconds(15);
  while (endpoint.hungUp() == 0 && Clock::now() < hangUp) std::this_thread::sleep_for(std::chrono::milliseconds(50));
  CHECK(endpoint.hungUp() == 1);
  endpoint.hold(false);
  openWindow();
  pump(h, 8, [] { return false; });
  CHECK(clickOn("view-generate"));
  CHECK(where(h, d, layoutFile, "turn-cancelled").has_value());
  saveShot(screen(d), "interrupted");
  CHECK(filesWith(generations, "") == recorded);  // an interrupted turn writes no Generation record
  CHECK(endpoint.posts().size() == 4);                   // and the reopened window runs nothing again

  if (g_failures) return bail();
  STAGE("interrupt image");
  // The same with an image: the turn is cancelled in the middle, and the instance's note (capped at 64 KB) must have arrived without
  // the image, or it would have been refused and nothing would show. The next window says that the turn had an image.
  endpoint.hold(true);
  openSheet();
  CHECK(clickOn("mode-new"));
  if (!pickImage(photo)) return bail();
  CHECK(typePrompt("calm morning"));
  CHECK(clickOn("generate"));
  CHECK(pump(h, 30, [&] { return endpoint.posts().size() == 5; }));
  pump(h, 2, [] { return false; });
  gui->destroy(h.plugin());
  for (Window w : windows) XDestroyWindow(d, w);
  windows.clear();
  const auto hangUp2 = Clock::now() + std::chrono::seconds(15);
  while (endpoint.hungUp() < 2 && Clock::now() < hangUp2) std::this_thread::sleep_for(std::chrono::milliseconds(50));
  CHECK(endpoint.hungUp() == 2);
  endpoint.hold(false);
  openWindow();
  pump(h, 8, [] { return false; });
  CHECK(clickOn("view-generate"));
  CHECK(where(h, d, layoutFile, "turn-cancelled").has_value());
  CHECK(where(h, d, layoutFile, "turn-interrupted-image").has_value());
  CHECK(!where(h, d, layoutFile, "turn-thumbnail").has_value());  // the thumbnail is not kept for a turn that never finished
  saveShot(screen(d), "interrupted-image");
  CHECK(filesWith(generations, "") == recorded);
  CHECK(endpoint.posts().size() == 5);
  for (const Request& r : endpoint.posts()) CHECK(r.body.find("file://") == std::string::npos);  // no dropped link was typed into a Prompt

  gui->destroy(h.plugin());
  for (Window w : windows) XDestroyWindow(d, w);
  XCloseDisplay(d);
  std::filesystem::remove_all(root);
  return finish();
}
