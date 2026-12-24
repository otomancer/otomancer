# WebView2 spike (issue #29)

Throwaway. Two small instruments that make no sound and show one page in a WebView2 window, so that you can check on your Windows PC
which process model to use for the Plugin's window: the webview in the host's process, or in a helper process. The result goes into
ADR 0006; this folder is then deleted.

Neither is the Otomancer Plugin (CLAP ids `app.otomancer.spike.webview2-inproc` and `app.otomancer.spike.webview2-helper`, other VST3
class UIDs), so they cannot clash with it or with a saved project. In your DAW they are called:

- **Otomancer WV2 Spike (in-process)**: choc's webview lives in the DAW's process, as a child window of the DAW's.
- **Otomancer WV2 Spike (helper process)**: `wv2spike-helper.exe` holds the webview; its window is made a child of the DAW's window
  across processes (`SetParent`), the same idea as GtkPlug on Linux. The helper ends by itself when the plugin goes (or the DAW dies).

## Get it and install it

The GitHub Actions run of the branch `spike/webview2-window` uploads the artifact **wv2spike-windows**. Unzip it. Copy:

- `CLAP\*` (two `.clap` files and `wv2spike-helper.exe`) into `C:\Program Files\Common Files\CLAP\`
- `VST3\*` (two `.vst3` files and `wv2spike-helper.exe`) into `C:\Program Files\Common Files\VST3\`

The helper must sit in the same folder as the plugin file (the helper-process plugin looks beside itself). If the `.vst3` came as a
folder, keep the folder and put `wv2spike-helper.exe` beside the DLL in `Contents\x86_64-win\`. Rescan plugins in Reaper and Bitwig.
The `.exe` is unsigned: SmartScreen or an antivirus may complain; allow it.

Needs the Evergreen WebView2 runtime (already on Windows 11 and on most up-to-date Windows 10).

Everything the spike does is logged to `%TEMP%\otomancer-wv2spike.log` (every process appends). Keep that file for the notes; delete it
before each run if you want a clean one.

## The checks

Do each check for **both** plugins, in **Reaper** and in **Bitwig**, and for **both** formats if you have time (CLAP first). The page
has a panel for each of 2, 3 and 4 below.

1. **Open, close, reopen.** Put the plugin on an instrument track and open its window. The page must appear, the "Frames drawn"
   counter must keep rising, and the first line of the page must name the right process model and a pid. Close the window, open it
   again, five times. Close the project with the window open. Note any freeze, crash, blank window or leftover process (Task Manager:
   `wv2spike-helper.exe` must disappear when the window closes).
2. **Resize.** Drag the window's edges (Bitwig and Reaper both) and, if the host has it, maximize. The page must follow and "Page size
   now" must change. Note flicker, a stale or black area, or a size that does not follow. Try a second monitor with another scale.
3. **Two instances.** Two instances of the same plugin, both windows open together, then one closed while the other stays. Each page
   shows its own instance number; both must stay alive. In-process: the same pid in both; helper: two different helper pids.
   Also try one of each plugin at the same time, and the same plugin on two tracks of two projects if the host allows it.
4. **Keyboard.** In the text field type letters, digits and spaces: all must arrive. Then click on the page's background and press
   the space bar: with the policy "release" (the default) the DAW should start and stop playback, and the page's key list must stay
   empty. Click the text field again: the space bar must type a space again, not toggle playback. Repeat with the other two policies
   ("forward" posts the space bar to the host by `PostMessage`; "none" is the webview alone) and with the focus target "the host's top
   window". Write down which combination works in each DAW. Also check that Ctrl+Z, Ctrl+C and Ctrl+V work in the text field.
5. **fetch, POST, streamed answer.** In the page's last panel: run "GET drip" (public, shows that chunks arrive spread over 5 s, not
   at the end), "POST echo" (public, a POST works and CORS is allowed), and then a streamed POST, one of:
   - "POST streamed, local server": in a terminal, `node stream-server.mjs` (in the artifact's folder); no key needed. Ten lines, one
     per second. Windows may ask you to allow the local network: note it if it does.
   - "POST streamed, Anthropic" or "OpenAI": paste your own key into the page's password field. It lives only in that request; it is
     in no file and nothing stores it.
   The pasted key stays in the page's field until the window closes (changing the preset clears it). Do not edit the URL while a key
   is filled in: the request would send it to whatever URL is there. Empty the field when you are done.
   The chunks must arrive spread over time. Note each result in each model, and whether the text field still takes keys while a
   request streams.
6. **Without the WebView2 runtime.** Do not uninstall anything. Close the DAW, set a machine-wide or user environment variable
   `WEBVIEW2_BROWSER_EXECUTABLE_FOLDER` to an empty folder (for example `C:\empty`), start the DAW from a new shell (Reaper and Bitwig
   inherit it), open each plugin. That is what WebView2 does with no runtime found. After about 6 seconds a plain text box must say
   that the page did not start (it shows the registry's runtime version, the variable and what choc reported). Note: does the DAW stay
   responsive while it waits, does the window close cleanly, what does the helper model do (does the helper stay alive?), what the log
   says. Then remove the variable. If you have a machine that really has no runtime, do it there too and note whether the registry
   line in the box says NOT FOUND.

## What to write down

For each of the two plugins, in each DAW (and format):

- Checks 1 to 6: works, works with a flaw (say which), or fails (say how: freeze, crash, blank, wrong size, lost keys).
- Whether the DAW ever froze or crashed, and whether it was while opening, closing, resizing or the second instance.
- The keyboard policy and focus target that worked (check 4) for each DAW.
- Check 5: which presets worked; the chunk timings if they look batched.
- Check 6: what was shown, how long it took, whether the DAW stayed responsive.
- Visible differences: flicker while resizing, the first paint time after opening (rough feel is enough), the page at 125% and 150% scaling.
- The DAW versions and Windows version; the lines of `%TEMP%\otomancer-wv2spike.log` around anything that failed (the log says
  "attached ... parent now the host's window" when `SetParent` worked, and what the focus calls returned).
- Which model you would choose for the Plugin, and why.

Then the ADR 0006 line for Windows ("in-process or helper process, and why") can be written from these notes.
