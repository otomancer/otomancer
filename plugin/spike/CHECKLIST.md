# Spike checklist

Run each row in **Reaper** and **Bitwig**, under **X11** and under **XWayland**: four combinations. Write the DAW version, the session type (`echo $XDG_SESSION_TYPE`) in the notes at the end. Keep `tail -f /tmp/otomancer-spike.log` open.

Mark each cell `ok`, `fail` (say how) or `n/a`.

| # | Check | Reaper X11 | Reaper XWayland | Bitwig X11 | Bitwig XWayland |
|---|-------|-----------|-----------------|-----------|-----------------|
| 1 | Add the instrument on a track and open its window. A dark page shows an `Origin:` line that is **not** http(s) (a custom scheme). | | | | |
| 2 | The log shows `gui.create`, `gui.set_parent`, `timer registered`, then `page: ["loaded", ...]`. If you see `HOST HAS NO TIMER SUPPORT`, note it: the host fails to drive GLib. | | | | |
| 3 | The page is alive: the clock in the header is the open time; resizing the window works and the page follows. | | | | |
| 4 | Close the window and open it again, 10 times. No crash, no freeze, no growing CPU use. | | | | |
| 5 | Two instances (two tracks) with both windows open at once. Both pages respond. | | | | |
| 6 | Delete an instance while its window is open. No crash. Close the project with windows open. No crash. | | | | |
| 7 | **Space bar**: click the track area so the page has no focused field, press space. The DAW transport toggles. If the page has taken the keyboard (focus stuck in the webview), note it. | | | | |
| 8 | Click into the API key box, type a few characters with spaces: they go to the box, and the transport does **not** toggle. Click out (a DAW area) and space works again. | | | | |
| 9 | **SSE**: paste an API key, pick Anthropic, press "Stream a short answer". The text appears progressively, not all at once. The last line shows `[ok]`, the chunk count (more than 1) and the time to first chunk. Try OpenAI too if you have a key (one provider is enough for the criterion). | | | | |
| 10 | Typing in the page while the DAW plays audio: no audio dropouts attributable to the window. | | | | |

Notes (DAW versions, desktop, GPU, anything odd):

## Reading the result

- Rows 1 to 8 and 9 pass in **both** DAWs, on X11 and XWayland: the webview stays in-process. Record it in ADR 0006, set its status to accepted for the spike part.
- Any crash, freeze or unusable window in either DAW (rows 1 to 6), or a keyboard that cannot return to the DAW (row 7): the Plugin moves the webview to a child process, as JUCE does. Record it in ADR 0006.
- Row 9 failing while the rest passes does not change the process choice. It means Stage 2 needs the native proxy for `fetch`. Record the status code or error from the page.
