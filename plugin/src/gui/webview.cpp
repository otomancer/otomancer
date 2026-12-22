#include "webview.h"

#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <string>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "ui_assets.h"

#define OTOMANCER_EXPORT __attribute__((visibility("default")))

namespace {
std::unique_ptr<choc::ui::WebView> g_view;
guint g_layoutTimer = 0;

// Test hook (plugin/tests/gui_test.cpp), on only where OTOMANCER_GUI_TEST names a file: about every 100 ms, the on-screen rectangles
// of the page's elements that carry a `data-testid` are written there, so a test can click where a control is instead of where it
// was. `at` is when the sample was asked for (CLOCK_MONOTONIC, microseconds), `scale` the device pixels per CSS pixel. The hook only
// reads the page and writes that file; nothing comes back from the file, and the page has no part in it.
gboolean sampleLayout(gpointer) {
  const char* file = std::getenv("OTOMANCER_GUI_TEST");
  if (!g_view || !file || !*file) return TRUE;
  const gint64 at = g_get_monotonic_time();
  const std::string path = file;
  g_view->evaluateJavascript(
      "(() => { const rects = {}; for (const e of document.querySelectorAll('[data-testid]')) { const r = e.getBoundingClientRect();"
      " if (r.width > 0 && r.height > 0) rects[e.dataset.testid] = [r.x, r.y, r.width, r.height]; }"
      " return JSON.stringify({ scale: window.devicePixelRatio, rects }); })()",
      [at, path](const std::string&, const choc::value::ValueView& result) {
        if (!result.isString()) return;
        std::string json(result.getString());
        json.pop_back();  // the closing brace: `at` goes in front of it
        json += ",\"at\":" + std::to_string(at) + "}";
        const std::string temporary = path + ".tmp";
        if (FILE* f = std::fopen(temporary.c_str(), "wb")) {
          std::fwrite(json.data(), 1, json.size(), f);
          std::fclose(f);
          std::error_code ignored;
          std::filesystem::rename(temporary, path, ignored);
        }
      });
  return TRUE;
}
}  // namespace

extern "C" OTOMANCER_EXPORT GtkWidget* otomancer_webview_create(void (*send)(const char*), void (*keyboard)(bool)) {
  choc::ui::WebView::Options options;
  options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
    const std::string clean = path.substr(0, path.find_first_of("?#"));
    const otomancer::UiAsset* asset = otomancer::uiAsset(clean.c_str());
    if (!asset) return std::nullopt;
    return choc::ui::WebView::Options::Resource(std::string_view(reinterpret_cast<const char*>(asset->data), asset->size), asset->mime);
  };
  g_view = std::make_unique<choc::ui::WebView>(options);
  if (!g_view->loadedOK()) {
    g_view.reset();
    return nullptr;
  }
  g_view->bind("otomancerSend", [send](const choc::value::ValueView& args) -> choc::value::Value {
    if (args.size() == 1 && args[0].isString()) send(std::string(args[0].getString()).c_str());
    return {};
  });
  g_view->bind("otomancerKeyboard", [keyboard](const choc::value::ValueView& args) -> choc::value::Value {
    if (args.size() == 1 && args[0].isBool()) keyboard(args[0].getBool());
    return {};
  });
  if (const char* file = std::getenv("OTOMANCER_GUI_TEST"); file && *file && !g_layoutTimer) g_layoutTimer = g_timeout_add(100, sampleLayout, nullptr);
  return GTK_WIDGET(g_view->getViewHandle());
}

extern "C" OTOMANCER_EXPORT void otomancer_webview_receive(const char* line) {
  if (!g_view) return;
  g_view->evaluateJavascript("window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");");
}

extern "C" OTOMANCER_EXPORT void otomancer_webview_destroy() {
  if (g_layoutTimer) g_source_remove(g_layoutTimer);
  g_layoutTimer = 0;
  g_view.reset();
}
