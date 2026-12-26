#!/usr/bin/env bash
# Runs the third-party validators on the built Plugin (Linux, macOS, Windows in Git Bash): clap-validator on the .clap and pluginval on the .vst3.
# On macOS and Windows they open it in the runner's own desktop (a WebView2 webview, which needs the WebView2 runtime). On Linux pluginval's editor tests open the Plugin's window (the helper process, docs/plugin-window.md) on a virtual X display: Xvfb,
# or a nested Xephyr where there is a display; with neither they are skipped and the script says so.
# clap-validator must be installed (cargo install --locked --git https://github.com/free-audio/clap-validator --rev 1ca4c22, the commit CI uses); pluginval (a
# pinned release, checked against its SHA-256) is downloaded to build/tools the first time. pluginval does not check CLAP.
# usage: scripts/check-plugin.sh   (after `pnpm build:plugin`)
set -euo pipefail
cd "$(dirname "$0")/.."

assets=build/plugin/assets
for f in "$assets/Otomancer.clap" "$assets/Otomancer.vst3"; do
  [ -e "$f" ] || { echo "check-plugin: $f is missing: run \"pnpm build:plugin\" first" >&2; exit 2; }
done
# What ships has no hook of the gui test (docs/plugin-window.md): its webview module is built apart (plugin_no_gui_hook checks it too).
if [ "$(uname -s)" = Linux ] || [ "$(uname -s)" = Darwin ]; then
  if grep -rqa OTOMANCER_GUI_TEST "$assets"; then
    echo "check-plugin: $assets carries the gui test's hook (OTOMANCER_GUI_TEST)" >&2; exit 1
  fi
fi
command -v clap-validator >/dev/null || { echo "check-plugin: clap-validator is not installed (https://github.com/free-audio/clap-validator)" >&2; exit 2; }

pluginval_version=v1.0.4
case "$(uname -s)" in
  Linux*)  pluginval_zip=pluginval_Linux.zip;   pluginval_bin=pluginval
           pluginval_sha256=c01c49d8063965c4c2dea8324468336768f5c9139e0b1caebde14c2400b55352 ;;
  Darwin*) pluginval_zip=pluginval_macOS.zip;   pluginval_bin=pluginval.app/Contents/MacOS/pluginval
           pluginval_sha256=3c4c533bda0c5059eea3ddaea752d757ee2025041f0f47e6bcb0e87f6082b29f ;;
  MINGW*|MSYS*|CYGWIN*) pluginval_zip=pluginval_Windows.zip; pluginval_bin=pluginval.exe
           pluginval_sha256=c08e61ce3b96db41636f8ec7e76f4c7e2c13ebdac7fa1b5a1f52b4f32ec715ab ;;
  *) echo "check-plugin: unsupported OS $(uname -s)" >&2; exit 2 ;;
esac
sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1"; else shasum -a 256 "$1"; fi | cut -d' ' -f1; }
tools=build/tools
if [ ! -x "$tools/$pluginval_bin" ]; then
  command -v curl >/dev/null || { echo "check-plugin: curl is needed to fetch pluginval" >&2; exit 2; }
  mkdir -p "$tools"
  curl -fsSL -o "$tools/pluginval.zip" "https://github.com/Tracktion/pluginval/releases/download/$pluginval_version/$pluginval_zip"
  [ "$(sha256 "$tools/pluginval.zip")" = "$pluginval_sha256" ] || { rm -f "$tools/pluginval.zip"; echo "check-plugin: pluginval download does not match its SHA-256" >&2; exit 1; }
  # unzip where there is one; otherwise bsdtar (Windows, macOS) reads zips
  # (Git Bash's own tar is GNU tar, which cannot: Windows' tar.exe is bsdtar)
  if command -v unzip >/dev/null; then unzip -oq "$tools/pluginval.zip" -d "$tools"
  elif [ -x /c/Windows/System32/tar.exe ]; then /c/Windows/System32/tar.exe -xf "$tools/pluginval.zip" -C "$tools"
  else tar -xf "$tools/pluginval.zip" -C "$tools"; fi
  chmod +x "$tools/$pluginval_bin"
fi

# The validators open the window: it must not read or write the developer's remembered window size.
data_home=$(mktemp -d)
export XDG_DATA_HOME="$data_home"
# On macOS the per-user folder and the window's log are under HOME (the window's folder `Library/Application Support/Otomancer`, `Library/Logs/Otomancer`).
case "$(uname -s)" in Darwin*) export HOME="$data_home" OTOMANCER_LOG_DIR="$data_home/log" ;; esac
# On Windows the per-user folder (the window's remembered size, the WebView2 data, the Library) is under %APPDATA%.
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) APPDATA=$(cygpath -w "$data_home"); export APPDATA ;; esac
# ... nor ask the developer's keychain for the provider keys the window looks for when it opens (docs/privacy.md, Plugin).
export OTOMANCER_KEYCHAIN=off
# (On Windows the WebView2 of pluginval's in-process run may still hold its files when the script ends: removing them is best effort.)
trap 'rm -rf "$data_home" 2>/dev/null || true' EXIT

echo "clap-validator: $assets/Otomancer.clap"
# Its output is kept and printed when it fails: a nonzero exit (a crashed or timed-out test) must never end the script silently.
cv_status=0
cv_output=$(clap-validator validate --hide-output "$assets/Otomancer.clap" 2>&1 | sed 's/\x1b\[[0-9;]*m//g'; exit "${PIPESTATUS[0]}") || cv_status=$?
summary=$(printf '%s\n' "$cv_output" | tail -n 1)
echo "$summary"
case "$summary" in
  *" 0 failed"*) [ "$cv_status" -eq 0 ] || { printf '%s\n' "$cv_output" >&2; echo "check-plugin: clap-validator exited with status $cv_status" >&2; exit 1; } ;;
  *) printf '%s\n' "$cv_output" >&2; echo "check-plugin: clap-validator reported failures" >&2; exit 1 ;;
esac
# Every test must pass or be skipped: a failure exits non-zero.
gui_args=(--skip-gui-tests)
xserver_pid=""
if [ "$(uname -s)" = Linux ]; then
  xserver=""
  if command -v Xvfb >/dev/null; then xserver=Xvfb; elif command -v Xephyr >/dev/null && [ -n "${DISPLAY:-}" ]; then xserver=Xephyr; fi
  if [ -n "$xserver" ]; then
    display_file=$(mktemp)
    if [ "$xserver" = Xvfb ]; then screen=(-screen 0 1200x900x24); else screen=(-screen 1200x900); fi
    "$xserver" -displayfd 3 "${screen[@]}" -ac -nolisten tcp 3>"$display_file" >/dev/null 2>&1 &
    xserver_pid=$!
    trap '[ -n "$xserver_pid" ] && kill "$xserver_pid" 2>/dev/null; rm -rf "$display_file" "$data_home" 2>/dev/null || true' EXIT
    for _ in $(seq 50); do [ -s "$display_file" ] && break; sleep 0.2; done
    if [ -s "$display_file" ]; then
      export DISPLAY=":$(cat "$display_file")"
      unset WAYLAND_DISPLAY
      gui_args=()
      echo "pluginval GUI tests on the virtual display $DISPLAY ($xserver)"
    fi
  fi
  [ ${#gui_args[@]} -eq 0 ] || echo "check-plugin: no virtual display (Xvfb, or Xephyr with a display): pluginval's GUI tests are skipped"
fi
case "$(uname -s)" in
  MINGW*|MSYS*|CYGWIN*) gui_args=(); echo "pluginval GUI tests: the Plugin's WebView2 window on this desktop" ;;
  Darwin*) gui_args=(); echo "pluginval GUI tests: the Plugin's window, a panel of the helper process, in this session" ;;
esac
echo "pluginval $pluginval_version, strictness 10: $assets/Otomancer.vst3"
pv_status=0
pv_output=$("$tools/$pluginval_bin" --validate-in-process ${gui_args[@]+"${gui_args[@]}"} --strictness-level 10 "$assets/Otomancer.vst3" 2>&1) || pv_status=$?
if [ "$pv_status" -ne 0 ]; then printf '%s\n' "$pv_output" >&2; echo "check-plugin: pluginval exited with status $pv_status" >&2; exit 1; fi
# The editor tests' own lines, so that a run that skipped them says so in the log.
printf '%s\n' "$pv_output" | grep -i "editor" || echo "check-plugin: pluginval ran no editor test"
printf '%s\n' "$pv_output" | tail -n 1
# On Windows pluginval's editor tests are only proof that the window opened if its webview left its data in the Plugin's own folder (the
# redirected one, not the developer's %APPDATA%): a test that finds no editor passes too.
case "$(uname -s)" in
  Darwin*)
    # A host scans a bundle in a process of its own, as pluginval does when it is not told to stay in its own: the VST3 must load that way too
    # (the spike's helper VST3 could not be added to Bitwig, #35).
    "$tools/$pluginval_bin" --skip-gui-tests --strictness-level 5 "$assets/Otomancer.vst3" >/dev/null 2>&1 || { echo "check-plugin: pluginval could not load the VST3 in a process of its own" >&2; "$tools/$pluginval_bin" --skip-gui-tests --strictness-level 5 "$assets/Otomancer.vst3" >&2 || true; exit 1; }
    echo "pluginval loaded the VST3 in a process of its own, as a scanner does"
    # pluginval passes with no editor at all: the Plugin's own log shows that its editor opened the window and the helper put its panel over it.
    for line in "helper started" "first frame" "shown (not key)"; do
      grep -q "$line" "$data_home/log/ui.log" 2>/dev/null || { echo "check-plugin: pluginval's editor tests left no \"$line\" in the window's log: no window was opened" >&2; cat "$data_home/log/ui.log" >&2 2>/dev/null; exit 1; }
    done
    echo "pluginval's editor tests opened the window (the helper started, placed its panel and showed it, not key)" ;;
  MINGW*|MSYS*|CYGWIN*)
    [ -d "$data_home/Otomancer/WebView2" ] || { echo "check-plugin: pluginval's editor tests left no WebView2 data in $data_home/Otomancer: no window was opened" >&2; exit 1; }
    echo "pluginval's editor tests opened the WebView2 window (its data is under the redirected %APPDATA%)" ;;
esac
