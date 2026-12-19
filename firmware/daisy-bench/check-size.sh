#!/usr/bin/env bash
# Compares the image size with the FLASH region of a libDaisy linker script.
# usage: arm-none-eabi-size build/x.elf | check-size.sh <linker-script>
# Berkeley size output on stdin (text, data, bss ...): text + data is what is stored in flash.
# Exit 0 when it fits, 1 when it does not, 2 when the region or the size cannot be read.
set -euo pipefail
lds="${1:?usage: check-size.sh <linker-script>}"
len="$(sed -nE 's/^[[:space:]]*FLASH[[:space:]]*(\([^)]*\))?[[:space:]]*:.*LENGTH[[:space:]]*=[[:space:]]*([0-9]+)([KkMm]?).*/\2\3/p' "$lds" | head -n 1)"
if [ -z "$len" ]; then
  echo "check-size: no FLASH region in $lds" >&2
  exit 2
fi
num="${len%%[KkMm]*}"
case "$len" in
  *[Kk]) cap=$((num * 1024)) ;;
  *[Mm]) cap=$((num * 1024 * 1024)) ;;
  *) cap=$num ;;
esac
read -r text data < <(awk 'NR==2 {print $1, $2}') || true
if ! [[ "${text:-}" =~ ^[0-9]+$ && "${data:-}" =~ ^[0-9]+$ ]]; then
  echo "check-size: cannot read text and data from the size output" >&2
  exit 2
fi
used=$((text + data))
echo "check-size: image $used bytes (text $text + data $data) of $cap bytes of FLASH in $(basename "$lds")"
if [ "$used" -gt "$cap" ]; then
  echo "check-size: the image does not fit: over by $((used - cap)) bytes (README: first-flash risks)" >&2
  exit 1
fi
