#!/bin/sh
# Pure local projection: executable assets stay immutable and no generic environment is exposed.
set -eu
encoded=$1
assets=$2
output=$3
# Character ranges below must describe ASCII regardless of the runtime locale.
export LC_ALL=C
case "$encoded" in
  ''|*[!A-Za-z0-9_-]*) exit 1 ;;
  *) [ "${#encoded}" -le 4096 ] || exit 1 ;;
esac
mkdir -p "$output"
for file in "$assets"/*; do
  [ "$file" = "$assets/index.html" ] || ln -sfn "$file" "$output/${file##*/}"
done
grep -Fq 'name="nolia-managed-analysis" content=""' "$assets/index.html"
sed "s/name=\"nolia-managed-analysis\" content=\"\"/name=\"nolia-managed-analysis\" content=\"$encoded\"/" "$assets/index.html" > "$output/index.html"
