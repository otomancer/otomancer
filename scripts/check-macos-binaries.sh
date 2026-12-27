#!/usr/bin/env bash
# macOS: every Mach-O of the built Plugin (the Plugin's own executables and the window's helper, inside both bundles) is arm64 only with a
# minimum of macOS 12.0 (ADR 0006), both bundles have an Info.plist that parses, and their bundle identifiers differ. Prints what a person
# looking into a host that will not load a bundle (Bitwig could not add the helper VST3, #35) would ask first: the plist, the signature
# and the linked libraries of each.
# usage: scripts/check-macos-binaries.sh [assets folder]   (after `pnpm build:plugin`)
set -euo pipefail
cd "$(dirname "$0")/.."
assets=${1:-build/plugin/assets}
status=0
count=0
while IFS= read -r f; do
  file -b "$f" | grep -q 'Mach-O' || continue
  count=$((count + 1))
  archs=$(lipo -archs "$f")
  minos=$(vtool -show-build "$f" | awk '$1 == "minos" { print $2; exit }')
  echo "$f: archs $archs, minos $minos"
  [ "$archs" = arm64 ] || { echo "check-macos-binaries: $f is not arm64 only ($archs)" >&2; status=1; }
  [ "$minos" = 12.0 ] || { echo "check-macos-binaries: $f has minimum macOS $minos, not 12.0" >&2; status=1; }
  echo "  linked: $(otool -L "$f" | tail -n +2 | awk '{print $1}' | tr '\n' ' ')"
done < <(find "$assets" -type f)
[ "$count" -eq 4 ] || { echo "check-macos-binaries: found $count Mach-O files under $assets, expected 4: the Plugin and the helper in each of the two bundles" >&2; status=1; }

ids=()
for bundle in "$assets"/Otomancer.clap "$assets"/Otomancer.vst3; do
  plist="$bundle/Contents/Info.plist"
  plutil -lint "$plist" >/dev/null || { echo "check-macos-binaries: $plist does not parse" >&2; status=1; }
  id=$(/usr/libexec/PlistBuddy -c "Print :CFBundleIdentifier" "$plist")
  exe=$(/usr/libexec/PlistBuddy -c "Print :CFBundleExecutable" "$plist")
  [ -x "$bundle/Contents/MacOS/$exe" ] || { echo "check-macos-binaries: $bundle has no executable $exe" >&2; status=1; }
  ids+=("$id")
  echo "$bundle: identifier $id, executable $exe, contents of Contents/MacOS: $(ls "$bundle/Contents/MacOS" | tr '\n' ' ') and of Contents/Helpers: $(ls "$bundle/Contents/Helpers" | tr '\n' ' ')"
  [ -x "$bundle/Contents/Helpers/otomancer-ui-helper" ] || { echo "check-macos-binaries: $bundle has no Contents/Helpers/otomancer-ui-helper" >&2; status=1; }
  [ "$(ls "$bundle/Contents/MacOS")" = "$exe" ] || { echo "check-macos-binaries: Contents/MacOS of $bundle holds more than $exe" >&2; status=1; }
  codesign -dvv "$bundle" 2>&1 | grep -E 'Identifier|Signature|Sealed|flags|Format' | sed 's/^/  codesign: /' || true
done
[ "${ids[0]}" != "${ids[1]}" ] || { echo "check-macos-binaries: both bundles have the identifier ${ids[0]}" >&2; status=1; }
exit $status
