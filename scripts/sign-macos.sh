#!/usr/bin/env bash
# Seals macOS plugin bundles with an ad hoc signature, as a whole: every executable inside a bundle first, then the bundle itself
# (`codesign --force --deep --sign -`). The linker signs only the Mach-O it writes; a bundle with that alone is not sealed, and a host
# may refuse to load it (a CLAP did not load, #34). Ad hoc means no identity: the build is not notarized, so the download's quarantine
# mark still has to be cleared (INSTALL.txt). Anything added to a bundle afterwards breaks the seal: run this last.
# usage: scripts/sign-macos.sh <bundle>...
set -euo pipefail
[ $# -gt 0 ] || { echo "sign-macos: no bundle given" >&2; exit 2; }
for bundle in "$@"; do
  [ -d "$bundle/Contents" ] || { echo "sign-macos: $bundle is not a bundle" >&2; exit 2; }
  # Nested code first, in the places a bundle keeps it (Contents/MacOS has the main executable and is required; Contents/Helpers is optional):
  # the signature of the bundle must seal signed parts.
  [ -d "$bundle/Contents/MacOS" ] || { echo "sign-macos: $bundle has no Contents/MacOS" >&2; exit 2; }
  found=0
  for dir in "$bundle/Contents/MacOS" "$bundle/Contents/Helpers"; do
    [ -d "$dir" ] || continue
    while IFS= read -r exe; do
      codesign --force --sign - "$exe"
      found=$((found + 1))
    done < <(find "$dir" -type f -perm -u+x)
  done
  [ "$found" -gt 0 ] || { echo "sign-macos: $bundle has no executable in Contents/MacOS" >&2; exit 2; }
  codesign --force --deep --sign - "$bundle"
  echo "sign-macos: $bundle sealed (ad hoc)"
done
