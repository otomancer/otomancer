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

using namespace gui;

namespace {

const char* const kKey = "sk-stand-in-KEY-7788";

struct Request {
  std::string method, path, authorization, origin, body;
};

// An OpenAI-compatible Chat Completions endpoint (server-sent events), on a loopback port. In `hold` mode it sends the start of an answer
// and then waits for the client to hang up, which is what a closed window does.
class StandIn {
 public:
  StandIn(std::string answer, std::string refinement) : answer_(std::move(answer)), refinement_(std::move(refinement)) {
    listener_ = socket(AF_INET, SOCK_STREAM, 0);
    int on = 1;
    setsockopt(listener_, SOL_SOCKET, SO_REUSEADDR, &on, sizeof on);
    sockaddr_in a = {};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    a.sin_port = 0;
    CHECK(bind(listener_, reinterpret_cast<sockaddr*>(&a), sizeof a) == 0);
    listen(listener_, 8);
    socklen_t len = sizeof a;
    getsockname(listener_, reinterpret_cast<sockaddr*>(&a), &len);
    port_ = ntohs(a.sin_port);
    thread_ = std::thread([this] { serve(); });
  }
  ~StandIn() {
    stop_ = true;
    thread_.join();
    for (std::thread& t : handlers_) t.join();
    close(listener_);
  }
  int port() const { return port_; }
  void hold(bool on) { hold_ = on; }
  std::vector<Request> posts() {
    std::lock_guard<std::mutex> lock(mutex_);
    std::vector<Request> out;
    for (const Request& r : requests_) if (r.method == "POST") out.push_back(r);
    return out;
  }
  int hungUp() const { return hungUp_; }

 private:
  void serve() {
    while (!stop_) {
      pollfd p = {listener_, POLLIN, 0};
      if (poll(&p, 1, 50) <= 0) continue;
      const int c = accept(listener_, nullptr, nullptr);
      if (c >= 0) handlers_.emplace_back([this, c] { handle(c); });
    }
  }
  static std::string lower(std::string s) {
    for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
    return s;
  }
  static std::string header(const std::string& head, const std::string& name) {
    const std::string h = lower(head), key = "\r\n" + lower(name) + ":";
    const size_t at = h.find(key);
    if (at == std::string::npos) return "";
    size_t from = at + key.size(), to = head.find("\r\n", from);
    std::string v = head.substr(from, to - from);
    while (!v.empty() && v.front() == ' ') v.erase(v.begin());
    return v;
  }
  static void sendAll(int c, const std::string& s) {
    size_t at = 0;
    while (at < s.size()) {
      const ssize_t n = send(c, s.data() + at, s.size() - at, MSG_NOSIGNAL);
      if (n <= 0) return;
      at += static_cast<size_t>(n);
    }
  }
  static std::string chunk(const std::string& text, const char* finish) {
    std::string choice = "{\"delta\":{\"content\":" + choc::json::getEscapedQuotedString(text) + "},\"finish_reason\":" + (finish ? std::string("\"") + finish + "\"" : "null") + "}";
    return "data: {\"choices\":[" + choice + "]}\n\n";
  }
  void handle(int c) {
    std::string in;
    char buf[4096];
    size_t headEnd = std::string::npos;
    while (headEnd == std::string::npos) {
      pollfd p = {c, POLLIN, 0};
      if (poll(&p, 1, 5000) <= 0) return (void)close(c);
      const ssize_t n = recv(c, buf, sizeof buf, 0);
      if (n <= 0) return (void)close(c);
      in.append(buf, static_cast<size_t>(n));
      headEnd = in.find("\r\n\r\n");
    }
    const std::string head = in.substr(0, headEnd);
    const size_t want = static_cast<size_t>(std::atol(header(head, "content-length").c_str()));
    while (in.size() < headEnd + 4 + want) {
      const ssize_t n = recv(c, buf, sizeof buf, 0);
      if (n <= 0) break;
      in.append(buf, static_cast<size_t>(n));
    }
    Request r;
    const size_t sp1 = head.find(' '), sp2 = head.find(' ', sp1 + 1);
    r.method = head.substr(0, sp1);
    r.path = head.substr(sp1 + 1, sp2 - sp1 - 1);
    r.authorization = header(head, "authorization");
    r.origin = header(head, "origin");
    r.body = in.substr(headEnd + 4);
    const std::string cors = "Access-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: " + header(head, "access-control-request-headers") +
                             "\r\nAccess-Control-Allow-Methods: POST, GET, OPTIONS\r\n";
    {
      std::lock_guard<std::mutex> lock(mutex_);
      requests_.push_back(r);
    }
    if (r.method == "OPTIONS") {
      sendAll(c, "HTTP/1.1 204 No Content\r\n" + cors + "Connection: close\r\n\r\n");
    } else if (r.method == "POST") {
      sendAll(c, "HTTP/1.1 200 OK\r\n" + cors + "Content-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n");
      if (hold_) {
        sendAll(c, chunk("{\"engine\":", nullptr));
        const auto until = Clock::now() + std::chrono::seconds(60);
        while (!stop_ && Clock::now() < until) {
          pollfd p = {c, POLLIN, 0};
          if (poll(&p, 1, 50) > 0 && recv(c, buf, sizeof buf, 0) <= 0) {
            ++hungUp_;
            break;
          }
        }
      } else {
        // A Refinement's request asks for the two declarations in its schema: it is answered with the Refinement's schema (the two declarations first).
        const std::string& answer = r.body.find("\"changesMacros\"") != std::string::npos ? refinement_ : answer_;
        for (size_t i = 0; i < answer.size(); i += 400) sendAll(c, chunk(answer.substr(i, 400), nullptr));
        sendAll(c, chunk("", "stop"));
        sendAll(c, "data: [DONE]\n\n");
      }
    } else {
      sendAll(c, "HTTP/1.1 404 Not Found\r\n" + cors + "Content-Length: 0\r\nConnection: close\r\n\r\n");
    }
    close(c);
  }

  std::string answer_, refinement_;
  int listener_ = -1, port_ = 0;
  std::atomic<bool> stop_{false}, hold_{false};
  std::atomic<int> hungUp_{0};
  std::thread thread_;
  std::vector<std::thread> handlers_;  // only the serve thread adds, and it has stopped by the time they are joined
  std::mutex mutex_;
  std::vector<Request> requests_;
};

std::string slurp(const std::filesystem::path& p) {
  std::ifstream in(p);
  return std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
}

// The files of a Library folder (docs/plugin-window.md, Library) whose text holds `needle`; with an empty needle, all of them.
size_t filesWith(const std::filesystem::path& folder, const char* needle) {
  size_t n = 0;
  std::error_code ignored;
  for (const auto& f : std::filesystem::directory_iterator(folder, ignored))
    if (f.path().filename().string()[0] != '.' && slurp(f.path()).find(needle) != std::string::npos) ++n;
  return n;
}

// Whether any file under `root` other than keys.json holds `needle` (the webview's storage and cache included).
bool anywhereExceptKeys(const std::filesystem::path& root, const char* needle) {
  std::error_code ignored;
  for (std::filesystem::recursive_directory_iterator it(root, std::filesystem::directory_options::skip_permission_denied, ignored), end; it != end; it.increment(ignored)) {
    if (!it->is_regular_file(ignored) || it->path().filename() == "keys.json") continue;
    if (slurp(it->path()).find(needle) != std::string::npos) return true;
  }
  return false;
}

// How many of a folder's records have `field` equal to `text` (the files are JSON objects, in whatever spacing the writer used).
size_t recordsWith(const std::filesystem::path& folder, const char* field, const std::string& text) {
  size_t n = 0;
  std::error_code ignored;
  for (const auto& f : std::filesystem::directory_iterator(folder, ignored)) {
    if (f.path().filename().string()[0] == '.') continue;
    try {
      const auto v = choc::json::parse(slurp(f.path()));
      n += v.hasObjectMember(field) && v[field].isString() && v[field].getString() == text;
    } catch (const std::exception&) {  // a file read while it is being replaced
    }
  }
  return n;
}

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
  StandIn endpoint(fresh, refined);
  const std::string origin = "http://127.0.0.1:" + std::to_string(endpoint.port());
  // The settings and the key as a user who had set up an OpenAI-compatible endpoint would have them.
  const std::string id = "endpoint:stand-in";
  std::ofstream(folder / "settings.json") << "{\"version\":1,\"provider\":\"" << id << "\",\"models\":{\"" << id << "\":\"stand-in-model\"},\"endpoints\":[{\"id\":\"" << id
                                          << "\",\"preset\":\"custom\",\"name\":\"Stand-in\",\"baseUrl\":\"" << origin << "/v1\"}]}";
  const std::filesystem::path keysFile = folder / "keys.json";
  std::ofstream(keysFile) << "{\"version\":1,\"keys\":{\"" << id << "@" << origin << "\":\"" << kKey << "\"}}";
  chmod(keysFile.c_str(), 0600);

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

  openWindow();
  pump(h, 8, [] { return false; });
  const std::filesystem::path entries = folder / "Library" / "entries", generations = folder / "Library" / "generations";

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

  // The window closed in the middle of a Generation: the call ends with it, and the next window shows the turn as interrupted.
  endpoint.hold(true);
  CHECK(clickOn("mode-new"));
  CHECK(typePrompt("stormy night"));
  CHECK(clickOn("generate"));
  CHECK(pump(h, 30, [&] { return endpoint.posts().size() == 3; }));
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
  CHECK(endpoint.posts().size() == 3);                   // and the reopened window runs nothing again

  gui->destroy(h.plugin());
  for (Window w : windows) XDestroyWindow(d, w);
  XCloseDisplay(d);
  std::filesystem::remove_all(root);
  return finish();
}
