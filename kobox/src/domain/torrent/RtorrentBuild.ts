// Where a pinned rTorrent build is installed: one directory per build, named
// by the sha256 pins.json gives its archive. A new pin never overwrites the
// binary members still run, so a member moves to it only when its config,
// written for that build, moves with it.
const BUILDS_DIR = '/usr/local/lib/kobox-rtorrent';

export interface RtorrentBuild {
  readonly directory: string;
  readonly binary: string;
}

export function rtorrentBuildAt(sha256: string): RtorrentBuild {
  const directory = `${BUILDS_DIR}/${sha256}`;
  return { directory, binary: `${directory}/bin/rtorrent` };
}

const DEBIAN_RTORRENT = '/usr/bin/rtorrent';

// The rTorrent a member's unit starts. Unpinned, it is Debian's, but Debian
// 13's 0.9.8 refuses the config KoBox now writes for 0.16: a box pins it.
export function rtorrentBinaryFor(pinnedSha256: string | undefined): string {
  return pinnedSha256 === undefined ? DEBIAN_RTORRENT : rtorrentBuildAt(pinnedSha256).binary;
}
