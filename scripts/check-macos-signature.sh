#!/usr/bin/env bash
# Fails if a macOS plugin bundle is not sealed as a whole: `codesign --verify --deep --strict` on every .clap and .vst3 in a folder (or in
# an archive, once it is extracted: what a user gets). The check proves it can fail: on copies of the first bundle it removes the seal, and
# it changes a sealed file, and each must make the verification fail; if one does not, the check itself is worthless and it fails.
# usage: scripts/check-macos-signature.sh <folder>
#        scripts/check-macos-signature.sh --archive <file.tar.gz>
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
if [ "${1:-}" = "--archive" ]; then
  [ -f "${2:-}" ] || { echo "check-macos-signature: no archive given" >&2; exit 2; }
  tar -xzf "$2" -C "$work"
  folder="$work"
else
  folder="${1:-}"
  [ -d "$folder" ] || { echo "check-macos-signature: no folder given" >&2; exit 2; }
fi

bundles=()
while IFS= read -r b; do bundles+=("$b"); done < <(find "$folder" -maxdepth 2 \( -name '*.clap' -o -name '*.vst3' \) -type d | sort)
[ ${#bundles[@]} -gt 0 ] || { echo "check-macos-signature: no .clap or .vst3 bundle in $folder" >&2; exit 1; }

status=0
for b in "${bundles[@]}"; do
  if out=$(codesign --verify --deep --strict --verbose=2 "$b" 2>&1); then
    echo "sealed: $b"
  else
    echo "check-macos-signature: $b is not sealed as a whole:" >&2
    printf '%s\n' "$out" >&2
    status=1
  fi
done
[ $status -eq 0 ] || exit 1

# The negative control, on copies in the scratch folder.
control="$work/control"
mkdir -p "$control"
cp -R "${bundles[0]}" "$control/unsealed.bundle"
rm -rf "$control/unsealed.bundle/Contents/_CodeSignature"
if codesign --verify --deep --strict "$control/unsealed.bundle" >/dev/null 2>&1; then
  echo "check-macos-signature: a bundle without its seal passes the verification: the check does not discriminate" >&2; exit 1
fi
cp -R "${bundles[0]}" "$control/changed.bundle"
echo "<!-- changed after sealing -->" >> "$control/changed.bundle/Contents/Info.plist"
if codesign --verify --deep --strict "$control/changed.bundle" >/dev/null 2>&1; then
  echo "check-macos-signature: a bundle changed after sealing passes the verification: the check does not discriminate" >&2; exit 1
fi
echo "negative control: an unsealed and a changed bundle both fail, as they must"
