// The Plugin window's helper process (docs/plugin-window.md, ADR 0006): its own GTK and choc webview, reparented into the Plugin
// host's X11 window, so the Plugin links no GTK and shares no GDK display with a host that has its own (Reaper does).
// Usage: otomancer-ui-helper <parent-xid> <width> <height>
// Standard input and output are one socket to the instance, one line per message. A line that starts with `{` is a message for
// the page (it reaches `window.otomancerReceive`); the page's `otomancerSend` writes its lines back. Other lines are commands:
// "size W H", "show", "hide". End of input (the Plugin closed, or the host died) quits.
#include <gtk/gtk.h>
#include <gtk/gtkx.h>
#include <gdk/gdkx.h>
#include <poll.h>
#include <unistd.h>

#include <cerrno>

#include <cstdio>
#include <cstdlib>
#include <cstring>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "ui_assets.h"

namespace {

GtkWidget* g_window = nullptr;
GtkWidget* g_webview = nullptr;
choc::ui::WebView* g_view = nullptr;
unsigned long g_parent = 0;
int g_width = 0, g_height = 0;
bool g_visible = true;  // what the host last asked for

// The window is a child of the host's, not a toplevel under a window manager: resize the X window directly, tell GTK its new size
// and allocate by hand (no ConfigureNotify reaches GTK's own layout cycle).
void applySize(int w, int h) {
  g_width = w;
  g_height = h;
  gtk_window_resize(GTK_WINDOW(g_window), w, h);
  gdk_window_resize(gtk_widget_get_window(g_window), w, h);
  gdk_display_flush(gdk_display_get_default());
  gtk_widget_set_size_request(g_webview, w, h);
  gtk_widget_queue_resize(g_window);
  GtkAllocation a = {0, 0, w, h};
  gtk_widget_size_allocate(g_window, &a);
  gtk_widget_queue_draw(g_window);
}

// Some hosts (Bitwig) resize their window without ever calling the plugin's set_size, so follow the parent window's own size too.
gboolean followParent(gpointer) {
  XWindowAttributes at;
  auto* display = GDK_DISPLAY_XDISPLAY(gdk_display_get_default());
  if (XGetWindowAttributes(display, static_cast<Window>(g_parent), &at) && at.width > 0 && at.height > 0 && (at.width != g_width || at.height != g_height))
    applySize(at.width, at.height);
  // A plug waits for its embedder to map it (XEMBED); a host whose window is a plain X window never does, so map it ourselves.
  XWindowAttributes own;
  GdkWindow* window = gtk_widget_get_window(g_window);
  if (g_visible && window && XGetWindowAttributes(display, GDK_WINDOW_XID(window), &own) && own.map_state == IsUnmapped) XMapWindow(display, GDK_WINDOW_XID(window));
  return TRUE;
}

void toPage(const char* line) {
  const std::string script = "window.otomancerReceive && window.otomancerReceive(" + choc::json::getEscapedQuotedString(line) + ");";
  g_view->evaluateJavascript(script);
}

// Standard output is the same socket as standard input, so reading without blocking makes writing not block either: wait for room.
void writeLine(const std::string& line) {
  size_t done = 0;
  while (done < line.size()) {
    const ssize_t n = write(1, line.data() + done, line.size() - done);
    if (n > 0) {
      done += static_cast<size_t>(n);
    } else if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
      pollfd room = {1, POLLOUT, 0};
      poll(&room, 1, 1000);
    } else if (!(n < 0 && errno == EINTR)) {
      return;  // the Plugin is gone
    }
  }
}

gboolean onInput(GIOChannel* channel, GIOCondition condition, gpointer) {
  for (;;) {
    gchar* line = nullptr;
    gsize length = 0, terminator = 0;
    const GIOStatus status = g_io_channel_read_line(channel, &line, &length, &terminator, nullptr);
    if (status == G_IO_STATUS_AGAIN) break;
    if (status != G_IO_STATUS_NORMAL) {  // end of input, or an error
      gtk_main_quit();
      return FALSE;
    }
    line[terminator] = '\0';
    int w, h;
    if (line[0] == '{') toPage(line);
    else if (std::sscanf(line, "size %d %d", &w, &h) == 2) applySize(w, h);
    else if (g_str_has_prefix(line, "show")) (g_visible = true, gtk_widget_show(g_window));
    else if (g_str_has_prefix(line, "hide")) (g_visible = false, gtk_widget_hide(g_window));
    g_free(line);
  }
  if (condition & (G_IO_HUP | G_IO_ERR)) {
    gtk_main_quit();
    return FALSE;
  }
  return TRUE;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc < 4) return 2;
  g_parent = std::strtoul(argv[1], nullptr, 0);
  g_width = std::atoi(argv[2]);
  g_height = std::atoi(argv[3]);
  // The host window is an X11 window (XWayland in a Wayland session): GTK must use X11 too.
  setenv("GDK_BACKEND", "x11", 1);
  if (!gtk_init_check(&argc, &argv)) return 3;

  choc::ui::WebView::Options options;
  options.fetchResource = [](const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource> {
    const std::string clean = path.substr(0, path.find_first_of("?#"));
    const otomancer::UiAsset* asset = otomancer::uiAsset(clean.c_str());
    if (!asset) return std::nullopt;
    return choc::ui::WebView::Options::Resource(std::string_view(reinterpret_cast<const char*>(asset->data), asset->size), asset->mime);
  };
  choc::ui::WebView view(options);
  if (!view.loadedOK()) return 4;
  g_view = &view;
  view.bind("otomancerSend", [](const choc::value::ValueView& args) -> choc::value::Value {
    if (args.size() == 1 && args[0].isString()) {
      const std::string_view text = args[0].getString();
      writeLine(std::string(text) + '\n');
    }
    return {};
  });

  // A GtkPlug made for the host's window is a real GDK child window of it, not a toplevel that was reparented: GDK resizes and
  // paints it itself, with no window manager involved.
  g_window = gtk_plug_new(static_cast<Window>(g_parent));
  gtk_window_set_default_size(GTK_WINDOW(g_window), g_width, g_height);
  g_webview = GTK_WIDGET(view.getViewHandle());
  gtk_container_add(GTK_CONTAINER(g_window), g_webview);
  gtk_widget_show(g_webview);
  gtk_widget_realize(g_window);
  gtk_widget_show(g_window);

  GIOChannel* input = g_io_channel_unix_new(0);
  g_io_channel_set_encoding(input, nullptr, nullptr);
  g_io_channel_set_flags(input, G_IO_FLAG_NONBLOCK, nullptr);
  g_io_add_watch(input, static_cast<GIOCondition>(G_IO_IN | G_IO_HUP | G_IO_ERR), onInput, nullptr);
  g_timeout_add(100, followParent, nullptr);
  gtk_main();
  g_view = nullptr;
  return 0;
}
