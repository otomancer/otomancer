#!/usr/bin/env bash
# Seals macOS plugin bundles with an ad hoc signature, as a whole: every executable inside a bundle first, then the bundle itself
# (`codesign --force --deep --sign -`). The linker signs only the Mach-O it writes; a bundle with that alone is not sealed, and a host
# may refuse to load it (the in-process CLAP did not load in the spike, #34). Ad hoc means no identity: not notarized, and the download's
# quarantine mark still has to be cleared (INSTALL.txt). Anything added to a bundle afterwards breaks the seal: run this last.
# usage: scripts/sign-macos.sh <bundle>...
set -euo pipefail
[ $# -gt 0 ] || { echo "sign-macos: no bundle given" >&2; exit 2; }
for bundle in "$@"; do
  [ -d "$bundle/Contents" ] || { echo "sign-macos: $bundle is not a bundle" >&2; exit 2; }
  # Nested code first (the main executable and, from the window's helper on, the helper beside it): a signature of the bundle must seal
  # signed parts.
  while IFS= read -r exe; do
    codesign --force --sign - "$exe"
  done < <(find "$bundle/Contents/MacOS" -type f -perm -u+x 2>/dev/null)
  codesign --force --deep --sign - "$bundle"
  echo "sign-macos: $bundle sealed (ad hoc)"
done
