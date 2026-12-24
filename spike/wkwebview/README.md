# WKWebView spike (issue #34)

Throwaway. Two small instruments that make no sound and show one page in a WKWebView window, so that you can check on your MacBook
(Apple Silicon, Sequoia) which process model to use for the Plugin's window on macOS: the webview in the host's process, or in a
helper process, and what an unsigned build can and cannot do. The result goes into ADR 0006; this folder is then deleted.

Neither is the Otomancer Plugin (CLAP ids `app.otomancer.spike.wkwebview-inproc` and `app.otomancer.spike.wkwebview-helper`, other
VST3 class UIDs), so they cannot clash with it or with a saved project. In your DAW they are called:

- **Otomancer WK Spike (in-process)**: the WKWebView is a subview of the DAW's own view, in the DAW's process.
- **Otomancer WK Spike (helper process)**: `wkspike-helper` (inside the plugin's bundle, `Contents/MacOS/`) holds the webview in a
  borderless panel of its own. macOS has no way to put one process's view inside another's (Windows has `SetParent`, Linux had
  `GtkPlug`), so this is the closest there is: the plugin tells the helper, ten times a second, where the DAW's view is on the screen,
  and the helper keeps its panel exactly over it, just above the DAW's window, at the same window level. The panel is not inside
  the DAW's window, so it may behave differently when the DAW's window is covered, moved, minimised, or when you switch away. How it
  behaves is part of the answer. Properties of this model, on purpose, that are not bugs to report:
  - The panel is **hidden whenever the DAW is not the active application**, so **Cmd+Tab away hides it**, and it comes back when you
    return. It is also hidden while another window of the DAW is in front over the same area, or a sheet or modal dialog is open
    (so that "Save changes?" and similar dialogs are not covered). The log says each time why it is hidden ("panel: hidden because ...").
  - In **Bitwig with plugins in a process of their own**, the plugin's process may never be the active application, so the panel may
    never show. If the helper window stays empty in that mode, that is the reason (see the log line "panel: hidden because") and it is
    the result for that mode, not a failure of your setup.
  - The keys: the panel does not take the keys when it appears, only when you click a text field in it. When you click elsewhere on the
    page ("release"), it takes itself off the screen and back (without the keys) and asks the DAW to become active, to hand the keys back.
    macOS may not let one process give the keys to another's window; the log line "focus released" says what happened, and whether the space
    bar then reaches the DAW is exactly what check 4 finds out.
  The helper ends by itself when the plugin goes (or the DAW dies).

## Where everything is written down (the log)

One file, written by every part of the spike (the DAW's process and the helper's), one line each:

    ~/Library/Logs/Otomancer/wkspike.log

(that is `/Users/<your name>/Library/Logs/Otomancer/wkspike.log`; it is a hidden-ish folder, so do not hunt for it in Finder).
The page shows this full path at the top and has a button **Show it in Finder**. If the button ever does nothing, use Terminal:

    open -R ~/Library/Logs/Otomancer/wkspike.log

Before each series of checks you can start a clean log: `rm -f ~/Library/Logs/Otomancer/wkspike.log`. The log never holds a key
(see check 5). The folder is in `~/Library/Logs` on purpose: macOS would ask a question for the DAW if the spike wrote to the Desktop,
Documents or Downloads, and that would muddy the test.

## Get it

The GitHub Actions run of the branch `spike/wkwebview-window` has one artifact, **wkspike-macos** (the other, `wkspike-ci-logs`, is
what CI saw). Download it with your browser (Safari or Chrome, like any file: the files must carry the "downloaded from the internet"
mark, see "Gatekeeper" below). Then, in Finder, double-click the zip. If another `wkspike-macos.zip` appears inside, double-click that
too (the inner zip may have another name, for example `wkspike-macos 2.zip` or `wkspike-macos (1).zip`: any `.zip` that appears is the one). You end up with a folder `wkspike-macos`, in Downloads, holding `CLAP`, `VST3`, `stream-server.mjs` and this README.

(The zip inside the artifact was made by `ditto` to keep bundles intact and executable. Do not repack it with other tools.)

## Gatekeeper, in two rounds

An unsigned program from the internet carries the mark `com.apple.quarantine`, and macOS may refuse it, or ask about it, when a DAW
loads it. We want to see both cases.

**Round A: as it came.** Copy the files into the plugin folders, without touching the mark:

    mkdir -p ~/Library/Audio/Plug-Ins/CLAP ~/Library/Audio/Plug-Ins/VST3
    cp -R ~/Downloads/wkspike-macos/CLAP/*.clap ~/Library/Audio/Plug-Ins/CLAP/
    cp -R ~/Downloads/wkspike-macos/VST3/*.vst3 ~/Library/Audio/Plug-Ins/VST3/

Check that the mark is there (this prints a number above 0 if it is):

    xattr -lr ~/Library/Audio/Plug-Ins/CLAP/OtomancerWKSpikeInproc.clap | grep -c quarantine

If it prints 0 the unzip did not keep the mark; go on anyway and say so. Rescan plugins in Reaper and Bitwig, and write down: do the
four plugins appear (two `.clap`, two `.vst3`), what dialog or message macOS showed (take a screenshot, also of "System Settings >
Privacy & Security" if it lists them), whether you could open them anyway, and what the log says.

**Round B: the mark removed.** The command that the real Plugin's install instructions would give:

    xattr -dr com.apple.quarantine ~/Library/Audio/Plug-Ins/CLAP/OtomancerWKSpike*.clap ~/Library/Audio/Plug-Ins/VST3/OtomancerWKSpike*.vst3

(If it prints "No such xattr", that is harmless: that file had no mark. A mark you see on a plugin you copied only from the zip means the zip kept it.) Quit and restart the DAW, rescan, and do all the checks below. If Round A already worked, Round B is the same checks with the
mark gone: do them once and say so.

Where the DAW is listed: Reaper (Preferences > Plug-ins > CLAP and VST, "Re-scan"), Bitwig (Settings > Plug-ins, "Rescan"). The
`.clap` files are in `~/Library/Audio/Plug-Ins/CLAP`, the `.vst3` in `~/Library/Audio/Plug-Ins/VST3`; both DAWs read these.

## The checks

Do each check for **both** plugins, in **Reaper** and in **Bitwig**, CLAP first and VST3 if you have time. The page has a panel for
each of 2 to 5.

0. **Where Bitwig runs plugins.** In Bitwig (Settings > Plug-ins; the wording may differ by version) there is a setting for the
   plug-in hosting mode: in Bitwig's own process, in a separate process per plugin, etc. Write down which one you used, and repeat
   the checks with another mode if you have time: it changes what "in the host's process" means.
1. **Open, close, reopen.** Put the plugin on an instrument track and open its window. The page must appear, "Frames drawn" must keep
   rising, and the first line must name the right process model and a pid. (Helper model: its panel is shown only while the DAW is
   the active application, and hidden when you switch to another one: that is on purpose, so that it does not float over other
   programs.) Close the window and open it again, five times. Close the
   project with the window open. Note any freeze, crash, blank window, or a panel left behind. Helper model: Terminal,
   `pgrep -fl wkspike-helper` shows one line per open window and nothing after all windows are closed (Activity Monitor shows
   `wkspike-helper` too).
2. **Resize.** Drag the window's edges (both DAWs) and, if the DAW has it, maximise. The page must follow and "Page size now" must
   change. Helper model: also move the DAW's window around, minimise it, cover it with another application's window, switch to another
   application and back, change to another Space, and note whether the helper's panel follows, stays behind, floats above everything,
   or leaves a gap. Note flicker, stale or black areas.
3. **Two instances.** Two instances of the same plugin, both windows open together, then one closed while the other stays. Each
   page shows its own instance number; both must stay alive. In-process: the same pid in both; helper: two helper pids. Also one of
   each plugin at the same time.
4. **Keyboard.** In the text field type letters, digits and spaces: all must arrive. Then click on the page's background and press the
   space bar: with the policy "release" (the default) the DAW should start and stop playback, and the page's key list must stay
   empty. Click the text field again: the space bar must type a space again, not toggle playback. Try also the policy "forward"
   (in-process only) and the focus target "the host window's content view". Write down which combination works in each DAW. Also
   check Cmd+Z, Cmd+C, Cmd+V, Cmd+A in the text field.
5. **fetch, POST, streamed answer.** The criterion is answered by one request with your own key: "POST streamed, Anthropic" or
   "OpenAI" (no Node.js needed): paste the key into the page's password field and press Run. The chunks must arrive spread over time,
   not all at the end. If the reply is an error such as "model not found" (the model names in the presets may be out of date), the
   request still got through and answered, but nothing streamed: change the model in the body and run again; that is not a failure of
   the window. Optional, without a key: "POST streamed, local server": in Terminal run
   `node ~/Downloads/wkspike-macos/stream-server.mjs` (needs Node.js; Ctrl+C ends it); ten lines, one per second. About the key: It lives only in the page's memory for that request: no part of the native code ever
   receives it, and the log does not contain it. Empty the field when you are done. If you edit the URL to another server while a key is filled in, the page refuses to send. Also try the public "GET drip" and "POST echo". Does the text field still take keys while a request streams?
6. **Keychain.** The page's last panel writes, reads and deletes a test value (the text "spike-test-value", not a secret) under the
   name `app.otomancer.spike.wkwebview-keychain-test`, in your login keychain, done by the process that holds the webview: the DAW
   (in-process model) or `wkspike-helper` (helper model). macOS may ask for your login password or for "Allow" /
   "Always Allow" (also if you delete the item in Terminal with `security`, or write it from a second DAW: those can show a dialog too): write down what the dialog said (screenshot) and what you chose. Press Write, Read, Delete. The second row asks
   for the data-protection keychain, which an unsigned program is expected to be refused (OSStatus -34018): just press it and
   keep what the page says. Then **the DAW restart**: press Write, quit the DAW completely, start it, open the window, press Read: does
   it still work, does macOS ask again? Press Delete at the end. Also try, with time: Write with one plugin, then Read with the
   other (and with the other DAW). The item belongs to the program that made it, and CI saw what happens otherwise: a Read of an
   item written by another unsigned program does not answer at all (it waits for a dialog that nobody can click on a runner). The
   page keeps working meanwhile and says "still waiting after 3 s: look for a macOS dialog"; it may be behind a window. Write down
   what the dialog says and what you chose.
7. **Anything else** you notice: slowness at the first paint, blurry text on your display, the right-click menu (Inspect Element is
   on), dragging a file onto the window.

## What to send back

- The log file `~/Library/Logs/Otomancer/wkspike.log` (attach the file; use "Show it in Finder" on the page). It holds the DAW's names
  and versions, the process ids, every dialog-free failure, and what the Keychain calls returned.
- macOS version (Apple menu > About This Mac), Reaper's and Bitwig's versions, Bitwig's hosting mode.
- For each of the two plugins, in each DAW (and format): checks 1 to 6 as "works", "works with a flaw (say which)" or "fails (say
  how: freeze, crash, blank, wrong size, lost keys)", and whether the DAW ever froze or crashed and when.
- Round A: what macOS showed, with screenshots. Round B: whether anything changed.
- Check 6: every dialog (screenshots), what you chose, the page's lines, and the result after the DAW restart.
- Which model you would choose for the Plugin on macOS, and why.

Then the ADR 0006 line for macOS ("in-process or helper process, and why") can be written from these notes.

## Remove the spike

    rm -rf ~/Library/Audio/Plug-Ins/CLAP/OtomancerWKSpike*.clap ~/Library/Audio/Plug-Ins/VST3/OtomancerWKSpike*.vst3
    rm -rf ~/Downloads/wkspike-macos ~/Downloads/wkspike-macos*.zip
    rm -f ~/Library/Logs/Otomancer/wkspike.log
    rmdir ~/Library/Logs/Otomancer 2>/dev/null
    security delete-generic-password -s app.otomancer.spike.wkwebview-keychain-test

(The last line prints "could not be found" if you already pressed Delete on the page: that is fine.) The log's folder is removed only if
it is empty, so nothing else in it is touched. Then rescan plugins in both DAWs.

WebKit also keeps a little data of its own (cookies, caches) for any program that shows a web page, and the spike does not turn that
off. The helper's is under its own name, and can be removed:

    rm -rf ~/Library/WebKit/wkspike-helper ~/Library/Caches/wkspike-helper

(folders that do not exist are fine). The in-process plugin's webview keeps its data under the **DAW's** name in the same two places
(`~/Library/WebKit/<the DAW>`, `~/Library/Caches/<the DAW>`): that is the DAW's own folder, so leave it; the spike's page stores
nothing in it that matters.

## What CI checked before you got this

The workflow builds on a macOS arm64 runner (macos-15, 15.8.x; one run on macos-26 as well) and fails, rather than skips, if any of this fails: both bundles of each format build;
every executable is arm64 only with minimum macOS 12.0 and a valid (linker-made, ad-hoc) signature; clap-validator passes on both
`.clap` files and pluginval on both `.vst3` files; and a small test host loads each `.clap` the way a DAW does, opens the window in a
real `NSWindow`, and checks in the log that the page loaded, follows a resize, that two instances live at once, that closing and
reopening works, that a `fetch` POST streamed four chunks spread over time, that the Keychain write, read and delete work in the
runner's session, that the key sent by the page is not in the log, and, for the helper model, that every helper started, exited with
code 0 and left no process behind. What CI cannot check is yours: a real DAW's keyboard and focus, resizing by hand, Gatekeeper on a
file from the internet, a Keychain dialog, a restart, and what you see.
