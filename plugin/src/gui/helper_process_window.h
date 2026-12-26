// Linux (X11): the window is a helper process that holds GTK and WebKitGTK, so that the Plugin links neither (ADR 0006,
// docs/plugin-window.md). Lines travel over a socket pair, one per line; "size W H" and "show"/"hide" are the helper's own.
// The channel itself, and `helperPath`, are helper_channel.h.
#pragma once
#include "helper_channel.h"
