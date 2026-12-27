// A stand-in for a provider and the checks on what it received and on what the Plugin wrote (the Generation tests: gui_generation_test.cpp on
// Linux, macos_image_test.mm on macOS): an OpenAI-compatible Chat Completions endpoint on a loopback port, and readers of the Library folder.
#pragma once
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <atomic>
#include <chrono>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "check.h"
#include "choc/text/choc_JSON.h"

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0  // macOS has no such flag: the program ignores SIGPIPE
#endif

namespace standin {


struct Request {
  std::string method, path, authorization, origin, body;
};

// An OpenAI-compatible Chat Completions endpoint (server-sent events), on a loopback port. In `hold` mode it sends the start of an answer
// and then waits for the client to hang up, which is what a closed window does.
class StandIn {
 public:
  StandIn(std::string answer, std::string refinement, std::string imageAnswer)
      : answer_(std::move(answer)), refinement_(std::move(refinement)), imageAnswer_(std::move(imageAnswer)) {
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
        const auto until = std::chrono::steady_clock::now() + std::chrono::seconds(60);
        while (!stop_ && std::chrono::steady_clock::now() < until) {
          pollfd p = {c, POLLIN, 0};
          if (poll(&p, 1, 50) > 0 && recv(c, buf, sizeof buf, 0) <= 0) {
            ++hungUp_;
            break;
          }
        }
      } else {
        // A Refinement's request asks for the two declarations in its schema: it is answered with the Refinement's schema (the two declarations first).
        // The schema of an image request has the Image reading first; a text-only request's has none.
        const std::string& answer = r.body.find("\"changesMacros\"") != std::string::npos ? refinement_ : r.body.find("imageReading") != std::string::npos ? imageAnswer_ : answer_;
        for (size_t i = 0; i < answer.size(); i += 400) sendAll(c, chunk(answer.substr(i, 400), nullptr));
        sendAll(c, chunk("", "stop"));
        sendAll(c, "data: [DONE]\n\n");
      }
    } else {
      sendAll(c, "HTTP/1.1 404 Not Found\r\n" + cors + "Content-Length: 0\r\nConnection: close\r\n\r\n");
    }
    close(c);
  }

  std::string answer_, refinement_, imageAnswer_;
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

// The bytes of base64 text.
std::string decode64(const std::string& text) {
  static const std::string table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  uint32_t acc = 0;
  int bits = 0;
  for (char c : text) {
    const size_t v = table.find(c);
    if (v == std::string::npos) continue;
    acc = acc << 6 | static_cast<uint32_t>(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<char>(acc >> bits & 255));
    }
  }
  return out;
}

// What a JPEG says about itself: its size (from the frame header) and the metadata segments it carries (APP1 is Exif and XMP, APP13 is
// Photoshop's, COM is a comment).
struct JpegFacts {
  bool jpeg = false;
  int width = 0, height = 0;
  bool metadata = false;
};
JpegFacts jpegFacts(const std::string& b) {
  JpegFacts f;
  if (b.size() < 4 || static_cast<uint8_t>(b[0]) != 0xFF || static_cast<uint8_t>(b[1]) != 0xD8) return f;
  f.jpeg = true;
  size_t at = 2;
  while (at + 4 <= b.size()) {
    if (static_cast<uint8_t>(b[at]) != 0xFF) break;
    const uint8_t marker = static_cast<uint8_t>(b[at + 1]);
    const size_t len = static_cast<uint8_t>(b[at + 2]) << 8 | static_cast<uint8_t>(b[at + 3]);
    if (marker == 0xE1 || marker == 0xED || marker == 0xFE) f.metadata = true;
    if ((marker >= 0xC0 && marker <= 0xC3) && at + 9 <= b.size()) {
      f.height = static_cast<uint8_t>(b[at + 5]) << 8 | static_cast<uint8_t>(b[at + 6]);
      f.width = static_cast<uint8_t>(b[at + 7]) << 8 | static_cast<uint8_t>(b[at + 8]);
      break;
    }
    at += 2 + len;
  }
  return f;
}

// The JPEG of the first `data:image/jpeg;base64,` URL in a request body.
std::string imageOfRequest(const std::string& body) {
  const std::string mark = "data:image/jpeg;base64,";
  const size_t at = body.find(mark);
  if (at == std::string::npos) return "";
  const size_t from = at + mark.size();
  return decode64(body.substr(from, body.find('"', from) - from));
}

// The Generation records with a `thumbnail` and an empty `text`: the thumbnails, decoded.
std::vector<std::string> thumbnailsOfImageOnlyRecords(const std::filesystem::path& folder) {
  std::vector<std::string> out;
  std::error_code ignored;
  for (const auto& f : std::filesystem::directory_iterator(folder, ignored)) {
    if (f.path().filename().string()[0] == '.') continue;
    try {
      const auto v = choc::json::parse(slurp(f.path()));
      if (v.hasObjectMember("thumbnail") && v["thumbnail"].isString() && v.hasObjectMember("text") && v["text"].getString().empty())
        out.push_back(decode64(std::string(v["thumbnail"].getString())));
    } catch (const std::exception&) {
    }
  }
  return out;
}

}  // namespace standin
