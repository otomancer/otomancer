// The webview the helper process loads (docs/plugin-window.md, Missing libwebkit2gtk-4.1): a module of its own, the only
// thing that links WebKitGTK, so that without the library the helper still starts and can say what to install.
#pragma once
#include <gtk/gtk.h>

extern "C" {
// The page, from the embedded assets, in a widget; nullptr if WebKitGTK cannot make one. `send` takes each line the page
// writes to the instance; `keyboard` is told whether the page wants the computer keyboard (a text field has focus).
GtkWidget* otomancer_webview_create(void (*send)(const char* line), void (*keyboard)(bool typing));
// Hands the page one line from the instance.
void otomancer_webview_receive(const char* line);
void otomancer_webview_destroy();
}
