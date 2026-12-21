#!/usr/bin/env bash
# Runs the third-party validators on the built Plugin (Linux): clap-validator on the .clap and pluginval on the .vst3.
# clap-validator must be installed (cargo install --git https://github.com/free-audio/clap-validator); pluginval (a
# pinned release, checked against its SHA-256) is downloaded to build/tools the first time. pluginval does not check CLAP,
# and has no GUI tests here because the Plugin has no GUI yet.
# usage: scripts/check-plugin.sh   (after `pnpm build:plugin`)
set -euo pipefail
cd "$(dirname "$0")/.."

assets=build/plugin/assets
for f in "$assets/Otomancer.clap" "$assets/Otomancer.vst3"; do
  [ -e "$f" ] || { echo "check-plugin: $f is missing: run \"pnpm build:plugin\" first" >&2; exit 2; }
done
command -v clap-validator >/dev/null || { echo "check-plugin: clap-validator is not installed (https://github.com/free-audio/clap-validator)" >&2; exit 2; }

pluginval_version=v1.0.4
pluginval_sha256=c01c49d8063965c4c2dea8324468336768f5c9139e0b1caebde14c2400b55352  # pluginval_Linux.zip
tools=build/tools
if [ ! -x "$tools/pluginval" ]; then
  command -v curl >/dev/null && command -v unzip >/dev/null || { echo "check-plugin: curl and unzip are needed to fetch pluginval" >&2; exit 2; }
  mkdir -p "$tools"
  curl -fsSL -o "$tools/pluginval.zip" "https://github.com/Tracktion/pluginval/releases/download/$pluginval_version/pluginval_Linux.zip"
  echo "$pluginval_sha256  $tools/pluginval.zip" | sha256sum -c - >/dev/null || { rm -f "$tools/pluginval.zip"; echo "check-plugin: pluginval download does not match its SHA-256" >&2; exit 1; }
  unzip -oq "$tools/pluginval.zip" -d "$tools"
  chmod +x "$tools/pluginval"
fi

echo "clap-validator: $assets/Otomancer.clap"
summary=$(clap-validator validate --hide-output "$assets/Otomancer.clap" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' | tail -n 1)
echo "$summary"
case "$summary" in *" 0 failed"*) ;; *) echo "check-plugin: clap-validator reported failures" >&2; exit 1 ;; esac
# Every test must pass or be skipped (the Plugin has no params or state yet): a failure exits non-zero.
echo "pluginval $pluginval_version, strictness 10: $assets/Otomancer.vst3"
"$tools/pluginval" --validate-in-process --skip-gui-tests --strictness-level 10 "$assets/Otomancer.vst3" 2>&1 | tail -n 1
