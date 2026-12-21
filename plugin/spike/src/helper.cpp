// The child process of the spike: its own GTK and choc webview, reparented into the host's
// X11 window. Usage: helper <parent-xid> <width> <height>
// Commands on stdin, one per line: "size W H", "show", "hide". EOF on stdin (the host died or
// the plugin closed the pipe) quits.
#include <gtk/gtk.h>
#include <gtk/gtkx.h>
#include <gdk/gdkx.h>

#include "choc/gui/choc_WebView.h"
#include "choc/text/choc_JSON.h"
#include "page.hpp"

#include <cstdio>
#include <cstdlib>

static GtkWidget* win = nullptr;
static GtkWidget* webviewWidget = nullptr;

static unsigned long parentXid = 0;
static int curW = 0, curH = 0;

static void applySize (int w, int h)
{
    // The window is a child of the host's, not a toplevel under a window manager: resize the
    // X window directly, tell GTK its new size, and allocate by hand (no ConfigureNotify
    // reaches GTK's own layout cycle).
    curW = w; curH = h;
    std::fprintf (stderr, "helper: size %d %d\n", w, h);
    gtk_window_resize (GTK_WINDOW (win), w, h);
    gdk_window_resize (gtk_widget_get_window (win), w, h);
    gdk_display_flush (gdk_display_get_default());
    gtk_widget_set_size_request (webviewWidget, w, h);
    gtk_widget_queue_resize (win);
    GtkAllocation a = { 0, 0, w, h };
    gtk_widget_size_allocate (win, &a);
    gtk_widget_queue_draw (win);
}

// Some hosts (Bitwig) resize their window without ever calling the plugin's set_size, so we
// also follow the parent window's own size.
static gboolean followParent (gpointer)
{
    XWindowAttributes at;
    auto* xd = GDK_DISPLAY_XDISPLAY (gdk_display_get_default());
    if (XGetWindowAttributes (xd, (Window) parentXid, &at) && at.width > 0 && at.height > 0
        && (at.width != curW || at.height != curH))
        applySize (at.width, at.height);
    return TRUE;
}

static gboolean onStdin (GIOChannel* ch, GIOCondition cond, gpointer)
{
    if (cond & (G_IO_HUP | G_IO_ERR)) { gtk_main_quit(); return FALSE; }
    gchar* line = nullptr; gsize len = 0;
    auto st = g_io_channel_read_line (ch, &line, &len, nullptr, nullptr);
    if (st == G_IO_STATUS_EOF) { gtk_main_quit(); return FALSE; }
    if (line)
    {
        int w, h;
        if (std::sscanf (line, "size %d %d", &w, &h) == 2) applySize (w, h);
        else if (g_str_has_prefix (line, "show")) gtk_widget_show (win);
        else if (g_str_has_prefix (line, "hide")) gtk_widget_hide (win);
        g_free (line);
    }
    return TRUE;
}

int main (int argc, char** argv)
{
    if (argc < 4) return 2;
    unsigned long parent = std::strtoul (argv[1], nullptr, 0);
    parentXid = parent;
    int w = std::atoi (argv[2]), h = std::atoi (argv[3]);
    curW = w; curH = h;
    // The host window is an X11 window (XWayland in a Wayland session): GTK must use X11 too.
    setenv ("GDK_BACKEND", "x11", 1);
    if (! gtk_init_check (&argc, &argv)) return 3;

    choc::ui::WebView::Options opts;
    opts.enableDebugMode = true;
    opts.fetchResource = [] (const std::string& path) -> std::optional<choc::ui::WebView::Options::Resource>
    {
        if (path == "/" || path == "/index.html")
            return choc::ui::WebView::Options::Resource (kPageHtml, "text/html");
        return std::nullopt;
    };
    choc::ui::WebView view (opts);
    if (! view.loadedOK()) return 4;
    view.bind ("spikeReport", [] (const choc::value::ValueView& args) -> choc::value::Value
    {
        std::fprintf (stderr, "page: %s\n", choc::json::toString (args).c_str());
        return {};
    });

    // A GtkPlug made for the host's window is a real GDK child window of it, not a toplevel
    // that was reparented: GDK resizes and paints it itself, with no window manager involved.
    win = gtk_plug_new ((Window) parent);
    gtk_window_set_default_size (GTK_WINDOW (win), w, h);
    webviewWidget = GTK_WIDGET (view.getViewHandle());
    g_signal_connect (webviewWidget, "size-allocate", G_CALLBACK (+[] (GtkWidget*, GdkRectangle* r, gpointer)
        { std::fprintf (stderr, "helper: webview allocated %dx%d\n", r->width, r->height); }), nullptr);
    gtk_container_add (GTK_CONTAINER (win), webviewWidget);
    gtk_widget_show (GTK_WIDGET (view.getViewHandle()));
    gtk_widget_realize (win);
    gtk_widget_show (win);

    auto* ch = g_io_channel_unix_new (0);
    g_io_add_watch (ch, (GIOCondition) (G_IO_IN | G_IO_HUP | G_IO_ERR), onStdin, nullptr);
    g_timeout_add (100, followParent, nullptr);
    gtk_main();
    return 0;
}
