#!/usr/bin/env bash
# Records the sha256 of upstream's libtorrent and rtorrent tarballs for a new
# version in upstream.sha256, which build.sh checks every download against.
# Upstream publishes no sums: these are taken from the download, over TLS,
# the week the version comes out, and never change after.
#
# Usage: add-upstream-sums.sh <version>
set -euo pipefail

version="$1"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
for name in libtorrent rtorrent; do
  file="$name-$version.tar.gz"
  if grep -q "  $file\$" "$here/upstream.sha256"; then
    echo "$file already recorded"
    continue
  fi
  curl -fsSL -o "$work/$file" "https://github.com/rakshasa/rtorrent/releases/download/v$version/$file"
  (cd "$work" && sha256sum "$file") >> "$here/upstream.sha256"
done
