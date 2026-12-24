import { describe, expect, it } from 'vitest';
import { rtorrentBinaryFor, rtorrentBuildAt } from '../../../../src/domain/torrent/RtorrentBuild.js';

describe('where a pinned rTorrent build lives', () => {
  // one directory per build: a new pin never overwrites the binary members
  // still run, so each member moves when its own config moves with it
  it('should_keep_each_pinned_build_in_its_own_directory', () => {
    const build = rtorrentBuildAt('f'.repeat(64));

    expect(build.directory).toBe(`/usr/local/lib/kobox-rtorrent/${'f'.repeat(64)}`);
    expect(build.binary).toBe(`/usr/local/lib/kobox-rtorrent/${'f'.repeat(64)}/bin/rtorrent`);
  });

  // a box whose pins leave rTorrent out runs Debian's, as it always did
  it('should_run_debian_s_rtorrent_when_none_is_pinned', () => {
    expect(rtorrentBinaryFor(undefined)).toBe('/usr/bin/rtorrent');
    expect(rtorrentBinaryFor('f'.repeat(64))).toBe(rtorrentBuildAt('f'.repeat(64)).binary);
  });
});
