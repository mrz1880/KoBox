import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { artifactPinsFrom, parsePinsFile } from '../../../src/interfaces/artifactPins.js';

const PINS_FILE = JSON.stringify({
  rutorrent: { url: 'https://example.net/rutorrent.tar.gz', sha256: 'a'.repeat(64) },
  nanomon: { url: 'https://example.net/nanomon', sha256: 'b'.repeat(64) },
  speedtest: { url: 'https://example.net/librespeed.tar.gz', sha256: 'c'.repeat(64) },
  nextcloud: { url: 'https://example.net/nextcloud.tar.bz2', sha256: 'd'.repeat(64) },
  nextcloudSso: { url: 'https://example.net/user_saml.tar.gz', sha256: 'e'.repeat(64) },
});

describe('the pinned releases a box installs', () => {
  it('should_carry_every_pin_a_component_needs_to_stop_skipping', () => {
    // the Nextcloud pins once went missing entirely: the component read
    // settings nothing ever filled, so it could only report "not pinned"
    const { pins } = artifactPinsFrom({ KOBOX_NEXTCLOUD_ADMIN_PASSWORD: 'chosen-by-the-operator' }, parsePinsFile(PINS_FILE));

    expect(pins).toEqual({
      rutorrentUrl: 'https://example.net/rutorrent.tar.gz',
      rutorrentSha256: 'a'.repeat(64),
      nanomonUrl: 'https://example.net/nanomon',
      nanomonSha256: 'b'.repeat(64),
      speedtestUrl: 'https://example.net/librespeed.tar.gz',
      speedtestSha256: 'c'.repeat(64),
      nextcloudUrl: 'https://example.net/nextcloud.tar.bz2',
      nextcloudSha256: 'd'.repeat(64),
      nextcloudAdminPassword: 'chosen-by-the-operator',
      nextcloudSsoUrl: 'https://example.net/user_saml.tar.gz',
      nextcloudSsoSha256: 'e'.repeat(64),
    });
  });

  // exactOptionalPropertyTypes: an absent key and a key holding undefined are
  // different things downstream
  it('should_leave_out_a_component_the_file_does_not_pin', () => {
    expect(Object.keys(artifactPinsFrom({}, parsePinsFile('{}')).pins)).toEqual([]);
  });

  it('should_treat_an_empty_admin_password_as_none', () => {
    expect(artifactPinsFrom({ KOBOX_NEXTCLOUD_ADMIN_PASSWORD: '' }, parsePinsFile('{}')).pins).toEqual({});
  });

  // the pins file is the one source: a variable left in worker.env from the
  // days pins lived there would be a second answer, and silently a stale one
  it('should_name_a_pin_variable_still_set_and_not_read_it', () => {
    const { pins, ignored } = artifactPinsFrom(
      { KOBOX_RUTORRENT_URL: 'https://example.net/old.tar.gz', KOBOX_NANOMON_SHA256: 'f'.repeat(64) },
      parsePinsFile(PINS_FILE),
    );

    expect(pins.rutorrentUrl).toBe('https://example.net/rutorrent.tar.gz');
    expect(ignored).toEqual(['KOBOX_RUTORRENT_URL', 'KOBOX_NANOMON_SHA256']);
  });

  it.each([
    ['a checksum that is not sha256', { nanomon: { url: 'https://example.net/n', sha256: 'abc' } }],
    ['a release fetched in the clear', { nanomon: { url: 'http://example.net/n', sha256: 'b'.repeat(64) } }],
    ['a component KoBox does not know', { plex: { url: 'https://example.net/p', sha256: 'b'.repeat(64) } }],
  ])('should_refuse_a_pins_file_with_%s', (_case, content) => {
    expect(() => parsePinsFile(JSON.stringify(content))).toThrow('pins file');
  });

  // the file every box reads: a typo there fails here, not at 05:00 on a Tuesday
  it('should_pin_every_component_in_the_file_kobox_ships', () => {
    const shipped = parsePinsFile(readFileSync('pins.json', 'utf8'));

    expect(Object.keys(shipped).sort()).toEqual(['nanomon', 'nextcloud', 'nextcloudSso', 'rutorrent', 'speedtest']);
  });
});

