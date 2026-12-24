#!/usr/bin/env bash
# Builds rTorrent and libtorrent from upstream's release tarballs, for the
# Debian release the box runs (13, trixie, x86_64), and packs them into one
# archive that `kobox install` fetches and checks against pins.json.
#
# Debian 13 ships rTorrent 0.9.8 (2019), which trackers now refuse for its
# known flaws. libtorrent is linked statically: the archive holds a single
# binary, and only Debian's own libraries (curl, ncurses, OpenSSL) stay shared.
#
# Usage: build.sh <version> <output dir>   (run as root in debian:trixie)
set -euo pipefail

version="$1"
# absolute: the build runs from a temporary directory
out="$(realpath -m "$2")"

# The upstream tarballs, pinned: a release re-tagged upstream fails the build.
declare -A SHA256=(
  [libtorrent-0.16.31.tar.gz]=5afb92262207c8e47de64c54960d996c82477b44bd53b91a94fd8002d3b15c79
  [rtorrent-0.16.31.tar.gz]=77b0f5dbc7a3b34ad1cd8054607f41930604c814696b7ae2dc50486772c565fa
)

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends \
  build-essential pkg-config ca-certificates curl \
  libcurl4-openssl-dev libncurses-dev libssl-dev zlib1g-dev >/dev/null

work="$(mktemp -d)"
cd "$work"
for name in libtorrent rtorrent; do
  file="$name-$version.tar.gz"
  expected="${SHA256[$file]:?no sha256 pinned for $file}"
  curl -fsSL -o "$file" "https://github.com/rakshasa/rtorrent/releases/download/v$version/$file"
  echo "$expected  $file" | sha256sum -c --quiet
  tar xzf "$file"
done

prefix="$work/prefix"
(
  cd "libtorrent-$version"
  ./configure --prefix="$prefix" --disable-shared --enable-static >/dev/null
  make -j"$(nproc)" >/dev/null
  make install >/dev/null
)
(
  cd "rtorrent-$version"
  PKG_CONFIG_PATH="$prefix/lib/pkgconfig" \
    ./configure --prefix=/usr/local --with-xmlrpc-tinyxml2 >/dev/null
  make -j"$(nproc)" >/dev/null
  make install DESTDIR="$work/stage" >/dev/null
)

strip "$work/stage/usr/local/bin/rtorrent"
"$work/stage/usr/local/bin/rtorrent" -h | head -1
mkdir -p "$out"
tar -C "$work/stage/usr/local" -czf "$out/rtorrent-$version-trixie-amd64.tar.gz" bin/rtorrent
sha256sum "$out/rtorrent-$version-trixie-amd64.tar.gz"
