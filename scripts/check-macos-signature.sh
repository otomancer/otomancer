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
  # The seal itself, not only a verification that passes: a bundle that was never sealed (its executable has the linker's signature and
  # nothing else) must not get through on a verifier that is lenient about it.
  if [ ! -f "$b/Contents/_CodeSignature/CodeResources" ]; then
    echo "check-macos-signature: $b has no Contents/_CodeSignature/CodeResources: it is not sealed" >&2
    status=1
  elif ! codesign -dvv "$b" 2>&1 | grep -q "Sealed Resources version"; then
    echo "check-macos-signature: $b has no \"Sealed Resources\" in its signature: it is not sealed" >&2
    status=1
  elif out=$(codesign --verify --deep --strict --verbose=2 "$b" 2>&1); then
    echo "sealed: $b"
  else
    echo "check-macos-signature: $b is not sealed as a whole:" >&2
    printf '%s\n' "$out" >&2
    status=1
  fi
done
[ $status -eq 0 ] || exit 1

# The negative controls, on copies in the scratch folder. First a bundle that was never sealed: its executables have the linker's kind of
# signature (ad hoc, on the file alone) and there is no seal, which is what a bundle built without the signing step is.
control="$work/control"
mkdir -p "$control"
cp -R "${bundles[0]}" "$control/never-sealed.bundle"
rm -rf "$control/never-sealed.bundle/Contents/_CodeSignature"
# Each executable is signed apart from the bundle (codesign on a bundle's main executable would seal the bundle) and put back.
while IFS= read -r exe; do
  cp "$exe" "$control/lone-executable"
  codesign --remove-signature "$control/lone-executable" >/dev/null 2>&1 || true
  codesign --force --sign - "$control/lone-executable" >/dev/null 2>&1 || true
  cp "$control/lone-executable" "$exe"
done < <(find "$control/never-sealed.bundle/Contents" -type f -perm -u+x \( -path '*/MacOS/*' -o -path '*/Helpers/*' \))
if codesign --verify --deep --strict "$control/never-sealed.bundle" >/dev/null 2>&1; then
  echo "check-macos-signature: a bundle that was never sealed passes the verification: the check does not discriminate" >&2; exit 1
fi
if codesign -dvv "$control/never-sealed.bundle" 2>&1 | grep -q "Sealed Resources version"; then
  echo "check-macos-signature: a bundle that was never sealed shows sealed resources: the check does not discriminate" >&2; exit 1
fi
# Then a sealed bundle changed afterwards.
cp -R "${bundles[0]}" "$control/changed.bundle"
echo "<!-- changed after sealing -->" >> "$control/changed.bundle/Contents/Info.plist"
if codesign --verify --deep --strict "$control/changed.bundle" >/dev/null 2>&1; then
  echo "check-macos-signature: a bundle changed after sealing passes the verification: the check does not discriminate" >&2; exit 1
fi
echo "negative control: a never-sealed and a changed bundle both fail, as they must"
