// The Plugin window's helper process (docs/plugin-window.md, ADR 0006): its own GTK and webview, in a window inside the Plugin
// host's X11 window, so the Plugin links no GTK and shares no GDK display with a host that has its own (Reaper does). The webview
// is a module loaded at run time (webview.h): the helper itself links no WebKitGTK.
// Usage: otomancer-ui-helper <parent-xid> <width> <height>
// Standard input and output are one socket to the instance, one line per message. A line that starts with `{` is a message for
// the page (it reaches `window.otomancerReceive`); the page's `otomancerSend` writes its lines back. Other lines are commands:
// "size W H", "show", "hide" in, and "size W H" out when the Plugin host's window changes size. End of input (the Plugin closed,
// or the host died) quits.
#include <gtk/gtk.h>
#include <gtk/gtkx.h>
#include <gdk/gdkx.h>
#include <poll.h>
#include <unistd.h>

#include <dlfcn.h>

#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#include "keyboard.h"
#include "webview.h"

namespace {

GtkWidget* g_window = nullptr;
GtkWidget* g_content = nullptr;  // the webview, or the message that stands in for it
decltype(&otomancer_webview_receive) g_receive = nullptr;
decltype(&otomancer_webview_destroy) g_destroy = nullptr;
otomancer::Keyboard g_keyboard;
unsigned long g_parent = 0;
int g_width = 0, g_height = 0;
int g_parentWidth = 0, g_parentHeight = 0;  // the Plugin host's window as last seen
bool g_visible = true;  // what the host last asked for

// The window is a child of the host's, not a toplevel under a window manager: resize the X window directly, tell GTK its new size
// and allocate by hand (no ConfigureNotify reaches GTK's own layout cycle).
void applySize(int w, int h) {
  g_width = w;
  g_height = h;
  gtk_window_resize(GTK_WINDOW(g_window), w, h);
  gdk_window_resize(gtk_widget_get_window(g_window), w, h);
  gdk_display_flush(gdk_display_get_default());
  gtk_widget_set_size_request(g_content, w, h);
  gtk_widget_queue_resize(g_window);
  GtkAllocation a = {0, 0, w, h};
  gtk_widget_size_allocate(g_window, &a);
  gtk_widget_queue_draw(g_window);
}

void writeLine(const std::string& line);

// Some hosts (Bitwig) resize their window without ever calling the plugin's set_size, so follow the parent window's own size too,
// and tell the Plugin, which remembers it. The size first seen is not a resize: it is followed, not reported.
gboolean followParent(gpointer) {
  XWindowAttributes at;
  auto* display = GDK_DISPLAY_XDISPLAY(gdk_display_get_default());
  if (XGetWindowAttributes(display, static_cast<Window>(g_parent), &at) && at.width > 0 && at.height > 0 &&
      (at.width != g_parentWidth || at.height != g_parentHeight)) {
    const bool resized = g_parentWidth != 0;
    g_parentWidth = at.width;
    g_parentHeight = at.height;
    if (at.width != g_width || at.height != g_height) applySize(at.width, at.height);
    if (resized) writeLine("size " + std::to_string(at.width) + " " + std::to_string(at.height) + "\n");
  }
  // A plug waits for its embedder to map it (XEMBED); a host whose window is a plain X window never does, so map it ourselves.
  XWindowAttributes own;
  GdkWindow* window = gtk_widget_get_window(g_window);
  if (g_visible && window && XGetWindowAttributes(display, GDK_WINDOW_XID(window), &own) && own.map_state == IsUnmapped) XMapWindow(display, GDK_WINDOW_XID(window));
  g_keyboard.refresh();
  return TRUE;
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
    if (line[0] == '{') {
      if (g_receive) g_receive(line);
    }
    else if (std::sscanf(line, "size %d %d", &w, &h) == 2) applySize(w, h);
    else if (g_str_has_prefix(line, "show")) (g_visible = true, gtk_widget_show(g_window));
    else if (g_str_has_prefix(line, "hide")) (g_keyboard.setTyping(false), g_visible = false, gtk_widget_hide(g_window));
    g_free(line);
  }
  if (condition & (G_IO_HUP | G_IO_ERR)) {
    gtk_main_quit();
    return FALSE;
  }
  return TRUE;
}

// Only the page's messages, which start with `{`: it cannot speak as the helper.
void toInstance(const char* line) {
  if (line[0] == '{') writeLine(std::string(line) + '\n');
}
void wantKeyboard(bool typing) { g_keyboard.setTyping(typing); }

// The webview module, beside this executable.
std::string webviewModule() {
  char path[4096];
  const ssize_t n = readlink("/proc/self/exe", path, sizeof path);
  const std::string self(path, n > 0 ? static_cast<size_t>(n) : 0);
  return self.substr(0, self.find_last_of('/') + 1) + "otomancer-ui-webview.so";
}

// The page in its webview, or, where that cannot be had, what to install (the Plugin plays either way).
GtkWidget* content() {
  std::string why;
  if (void* module = dlopen(webviewModule().c_str(), RTLD_NOW | RTLD_LOCAL)) {
    auto create = reinterpret_cast<decltype(&otomancer_webview_create)>(dlsym(module, "otomancer_webview_create"));
    g_receive = reinterpret_cast<decltype(&otomancer_webview_receive)>(dlsym(module, "otomancer_webview_receive"));
    g_destroy = reinterpret_cast<decltype(&otomancer_webview_destroy)>(dlsym(module, "otomancer_webview_destroy"));
    if (create && g_receive && g_destroy)
      if (GtkWidget* view = create(toInstance, wantKeyboard)) return view;
    why = "The webview could not be created.";
  } else {
    const char* error = dlerror();
    why = error ? error : "";
  }
  g_receive = nullptr;
  // The loader names the library it could not load: only then is installing it the answer.
  const bool missing = why.find("libwebkit2gtk") != std::string::npos || why.find("libjavascriptcoregtk") != std::string::npos;
  const std::string text =
      (missing ? std::string("Otomancer is playing, but its window needs libwebkit2gtk-4.1.\n\n"
                             "Install it, then close and reopen this window:\n"
                             "Debian, Ubuntu:  sudo apt install libwebkit2gtk-4.1-0\n"
                             "Fedora:  sudo dnf install webkit2gtk4.1\n"
                             "Arch:  sudo pacman -S webkit2gtk-4.1\n\n")
               : std::string("Otomancer is playing, but its window could not be opened.\n\n")) +
      why;
  GtkWidget* label = gtk_label_new(text.c_str());
  gtk_label_set_line_wrap(GTK_LABEL(label), TRUE);
  gtk_label_set_line_wrap_mode(GTK_LABEL(label), PANGO_WRAP_WORD_CHAR);
  gtk_label_set_justify(GTK_LABEL(label), GTK_JUSTIFY_CENTER);
  return label;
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

  // A GtkPlug made for the host's window is a real GDK child window of it, not a toplevel that was reparented: GDK resizes and
  // paints it itself, with no window manager involved.
  g_window = gtk_plug_new(static_cast<Window>(g_parent));
  gtk_window_set_default_size(GTK_WINDOW(g_window), g_width, g_height);
  g_content = content();
  gtk_container_add(GTK_CONTAINER(g_window), g_content);
  gtk_widget_show(g_content);
  gtk_widget_realize(g_window);
  gtk_widget_show(g_window);
  g_keyboard.attach(GDK_DISPLAY_XDISPLAY(gdk_display_get_default()), GDK_WINDOW_XID(gtk_widget_get_window(g_window)), static_cast<Window>(g_parent));

  GIOChannel* input = g_io_channel_unix_new(0);
  g_io_channel_set_encoding(input, nullptr, nullptr);
  g_io_channel_set_flags(input, G_IO_FLAG_NONBLOCK, nullptr);
  g_io_add_watch(input, static_cast<GIOCondition>(G_IO_IN | G_IO_HUP | G_IO_ERR), onInput, nullptr);
  g_timeout_add(100, followParent, nullptr);
  gtk_main();
  g_keyboard.setTyping(false);
  g_receive = nullptr;
  if (g_destroy) g_destroy();
  return 0;
}
