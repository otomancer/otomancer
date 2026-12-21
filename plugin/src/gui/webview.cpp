#include "webview.h"

#include <memory>
#include <string>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "ui_assets.h"

#define OTOMANCER_EXPORT __attribute__((visibility("default")))

namespace {
std::unique_ptr<choc::ui::WebView> g_view;
}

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
  return GTK_WIDGET(g_view->getViewHandle());
}

extern "C" OTOMANCER_EXPORT void otomancer_webview_receive(const char* line) {
  if (!g_view) return;
  g_view->evaluateJavascript("window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");");
}

extern "C" OTOMANCER_EXPORT void otomancer_webview_destroy() { g_view.reset(); }
