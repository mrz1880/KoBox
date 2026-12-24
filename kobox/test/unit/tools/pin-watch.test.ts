import { describe, expect, it } from 'vitest';
import { e2ePinsFrom, nextStep, planPins, versionIn, withPin } from '../../../src/tools/pinWatch.js';

describe('the version a pinned url names', () => {
  it.each([
    ['https://github.com/Novik/ruTorrent/archive/refs/tags/v5.3.29.tar.gz', '5.3.29'],
    ['https://github.com/mrz1880/nanomon/releases/download/v0.6.2/nanomon-x86_64-unknown-linux-musl', '0.6.2'],
    ['https://download.nextcloud.com/server/releases/nextcloud-35.0.4.tar.bz2', '35.0.4'],
  ])('should_read_%s_as_%s', (url, version) => {
    expect(versionIn(url)?.toString()).toBe(version);
  });
});

describe('what a newer upstream release calls for', () => {
  const pinned = 'https://example.org/tool-v1.4.2.tar.gz';

  it('should_ask_for_nothing_when_the_pin_is_the_newest', () => {
    expect(nextStep({ component: 'rutorrent', pinned, newest: ['1.4.2', '1.3.0'] })).toEqual({ kind: 'up-to-date' });
  });

  // ten is newer than nine, whatever a string comparison says
  it('should_propose_the_newest_release_compared_number_by_number', () => {
    expect(nextStep({ component: 'rutorrent', pinned, newest: ['1.4.10', '1.4.9'] })).toEqual({
      kind: 'update',
      version: '1.4.10',
    });
  });

  // a major Nextcloud needs PHP and user_saml checked by a person first
  it('should_keep_nextcloud_within_its_major_and_flag_the_next_one', () => {
    const step = nextStep({
      component: 'nextcloud',
      pinned: 'https://download.nextcloud.com/server/releases/nextcloud-35.0.4.tar.bz2',
      newest: ['36.0.0', '35.0.5', '35.0.4'],
    });

    expect(step).toEqual({ kind: 'update', version: '35.0.5', nextMajor: '36.0.0' });
  });

  it('should_flag_a_new_nextcloud_major_alone_when_the_current_one_is_up_to_date', () => {
    const step = nextStep({
      component: 'nextcloud',
      pinned: 'https://download.nextcloud.com/server/releases/nextcloud-35.0.5.tar.bz2',
      newest: ['36.0.1', '35.0.5'],
    });

    expect(step).toEqual({ kind: 'up-to-date', nextMajor: '36.0.1' });
  });
});

describe('a pins file with one release changed', () => {
  it('should_change_that_component_only_and_keep_the_layout', () => {
    const before = `${JSON.stringify({ rutorrent: { url: 'https://a/1', sha256: 'a'.repeat(64) }, nanomon: { url: 'https://b/1', sha256: 'b'.repeat(64) } }, null, 2)}\n`;

    const after = withPin(before, 'nanomon', { url: 'https://b/2', sha256: 'c'.repeat(64) });

    expect(after).toBe(
      `${JSON.stringify({ rutorrent: { url: 'https://a/1', sha256: 'a'.repeat(64) }, nanomon: { url: 'https://b/2', sha256: 'c'.repeat(64) } }, null, 2)}\n`,
    );
  });
});

// the e2e runs members on the rTorrent build the box runs, and no other real release
describe('the pins the e2e runs with', () => {
  it('should_carry_the_shipped_rtorrent_build_alone', () => {
    const shipped = JSON.stringify({
      rutorrent: { url: 'https://example.org/rutorrent-v5.3.29.tar.gz', sha256: 'a'.repeat(64) },
      rtorrent: { url: 'https://example.org/rtorrent-0.16.32-trixie-amd64.tar.gz', sha256: 'b'.repeat(64) },
    });

    expect(JSON.parse(e2ePinsFrom(shipped))).toEqual({
      rtorrent: { url: 'https://example.org/rtorrent-0.16.32-trixie-amd64.tar.gz', sha256: 'b'.repeat(64) },
    });
  });
});

describe('the week\'s plan for every pinned component', () => {
  it('should_propose_each_newer_release_with_its_checked_sum_and_flag_a_new_nextcloud_major', async () => {
    const pins = JSON.stringify({
      speedtest: { url: 'https://github.com/librespeed/speedtest-cli/releases/download/v1.0.15/l.tar.gz', sha256: 'a'.repeat(64) },
      nextcloud: { url: 'https://download.nextcloud.com/server/releases/nextcloud-35.0.5.tar.bz2', sha256: 'b'.repeat(64) },
    });
    const upstream = {
      versions: (component: string) => Promise.resolve(component === 'speedtest' ? ['v1.0.16', 'v1.0.15'] : ['36.0.0', '35.0.5']),
      release: (component: string, version: string) =>
        Promise.resolve({ url: `https://example.org/${component}-${version}`, sha256: 'c'.repeat(64) }),
    };

    expect(await planPins(pins, upstream)).toEqual([
      {
        component: 'speedtest',
        from: '1.0.15',
        to: '1.0.16',
        url: 'https://example.org/speedtest-1.0.16',
        sha256: 'c'.repeat(64),
      },
      { component: 'nextcloud', from: '35.0.5', nextMajor: '36.0.0' },
    ]);
  });

  // KoBox builds the rTorrent it pins: a newer upstream release is an issue
  // saying what to build, never a pull request pinning upstream's source
  it('should_flag_a_newer_rtorrent_for_kobox_to_build', async () => {
    const pins = JSON.stringify({
      rtorrent: {
        url: 'https://github.com/mrz1880/KoBox/releases/download/rtorrent-v0.16.31/rtorrent-0.16.31-trixie-amd64.tar.gz',
        sha256: 'a'.repeat(64),
      },
    });
    const upstream = {
      versions: () => Promise.resolve(['v0.16.32', 'v0.16.31']),
      release: () => Promise.reject(new Error('an rTorrent release is built, not fetched')),
    };

    expect(await planPins(pins, upstream)).toEqual([{ component: 'rtorrent', from: '0.16.31', toBuild: '0.16.32' }]);
  });
});
