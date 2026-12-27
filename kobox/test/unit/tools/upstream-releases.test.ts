import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { UpstreamReleases } from '../../../src/tools/upstreamReleases.js';

const BODY = Buffer.from('a release');
const NANOMON = 'https://github.com/mrz1880/nanomon';
const SHA = createHash('sha256').update(BODY).digest('hex');

// answers by whole url: JSON for an object, text for a string, bytes for a Buffer
function upstream(routes: Record<string, unknown>) {
  return (url: string) => {
    const body = routes[url];
    return Promise.resolve({
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      json: () => Promise.resolve(body),
      text: () => Promise.resolve(String(body)),
      arrayBuffer: () => Promise.resolve(Uint8Array.from(Buffer.isBuffer(body) ? body : Buffer.from(String(body))).buffer),
    });
  };
}

describe('the releases upstream publishes', () => {
  it('should_list_a_github_project_s_releases_leaving_drafts_and_previews_out', async () => {
    const releases = new UpstreamReleases(
      upstream({
        'https://api.github.com/repos/librespeed/speedtest-cli/releases?per_page=20': [
          { tag_name: 'v1.0.16', draft: false, prerelease: false, assets: [] },
          { tag_name: 'v1.1.0-rc1', draft: false, prerelease: true, assets: [] },
          { tag_name: 'v1.0.15', draft: false, prerelease: false, assets: [] },
        ],
      }),
    );

    expect(await releases.versions('speedtest')).toEqual(['v1.0.16', 'v1.0.15']);
  });

  it('should_fetch_the_asset_kobox_installs_and_check_it_against_the_published_digest', async () => {
    const asset = 'https://github.com/librespeed/speedtest-cli/releases/download/v1.0.16/librespeed-cli_1.0.16_linux_amd64.tar.gz';
    const releases = new UpstreamReleases(
      upstream({
        'https://api.github.com/repos/librespeed/speedtest-cli/releases?per_page=20': [
          {
            tag_name: 'v1.0.16',
            draft: false,
            prerelease: false,
            assets: [
              { name: 'librespeed-cli_1.0.16_windows_amd64.zip', browser_download_url: 'https://x/win', digest: null },
              { name: 'librespeed-cli_1.0.16_linux_amd64.tar.gz', browser_download_url: asset, digest: `sha256:${SHA}` },
            ],
          },
        ],
        [asset]: BODY,
      }),
    );

    expect(await releases.release('speedtest', '1.0.16')).toEqual({ url: asset, sha256: SHA });
  });

  it('should_refuse_an_asset_that_does_not_match_its_published_digest', async () => {
    const asset = 'https://github.com/mrz1880/nanomon/releases/download/v0.7.0/nanomon-x86_64-unknown-linux-musl';
    const releases = new UpstreamReleases(
      upstream({
        [`${NANOMON.replace('https://github.com/', 'https://api.github.com/repos/')}/releases?per_page=20`]: [
          {
            tag_name: 'v0.7.0',
            draft: false,
            prerelease: false,
            assets: [{ name: 'nanomon-x86_64-unknown-linux-musl', browser_download_url: asset, digest: `sha256:${'0'.repeat(64)}` }],
          },
        ],
        [asset]: BODY,
      }),
    );

    await expect(releases.release('nanomon', '0.7.0')).rejects.toThrow('does not match');
  });

  // ruTorrent publishes no asset: KoBox installs the tag's source archive
  it('should_pin_rutorrent_to_the_source_archive_of_its_tag', async () => {
    const archive = 'https://github.com/Novik/ruTorrent/archive/refs/tags/v5.3.30.tar.gz';
    const releases = new UpstreamReleases(
      upstream({
        'https://api.github.com/repos/Novik/ruTorrent/releases?per_page=20': [
          { tag_name: 'v5.3.30', draft: false, prerelease: false, assets: [] },
        ],
        [archive]: BODY,
      }),
    );

    expect(await releases.release('rutorrent', '5.3.30')).toEqual({ url: archive, sha256: SHA });
  });

  it('should_read_nextcloud_s_releases_from_its_download_listing_and_check_the_published_sum', async () => {
    const tarball = 'https://download.nextcloud.com/server/releases/nextcloud-35.0.5.tar.bz2';
    const releases = new UpstreamReleases(
      upstream({
        'https://download.nextcloud.com/server/releases/':
          '<a href="nextcloud-35.0.4.tar.bz2">x</a><a href="nextcloud-35.0.5.tar.bz2">x</a><a href="nextcloud-35.0.5.tar.bz2.sha256">x</a><a href="nextcloud-35.0.5.zip">x</a>',
        [`${tarball}.sha256`]: `${SHA}  nextcloud-35.0.5.tar.bz2\n`,
        [tarball]: BODY,
      }),
    );

    expect(await releases.versions('nextcloud')).toEqual(['35.0.4', '35.0.5']);
    expect(await releases.release('nextcloud', '35.0.5')).toEqual({ url: tarball, sha256: SHA });
  });

  it('should_not_take_a_release_whose_version_merely_ends_like_the_one_asked', async () => {
    const releases = new UpstreamReleases(
      upstream({
        'https://api.github.com/repos/Novik/ruTorrent/releases?per_page=20': [
          { tag_name: 'v15.3.30', draft: false, prerelease: false, assets: [] },
          { tag_name: 'v5.3.30', draft: false, prerelease: false, assets: [] },
        ],
        'https://github.com/Novik/ruTorrent/archive/refs/tags/v5.3.30.tar.gz': BODY,
      }),
    );

    expect((await releases.release('rutorrent', '5.3.30')).url).toContain('/v5.3.30.tar.gz');
  });

  // anonymous calls share 60 an hour per address, which CI machines have in common
  it('should_identify_itself_to_the_github_api_and_to_no_other_host', async () => {
    const archive = 'https://github.com/Novik/ruTorrent/archive/refs/tags/v5.3.30.tar.gz';
    const api = 'https://api.github.com/repos/Novik/ruTorrent/releases?per_page=20';
    const answer = upstream({
      [api]: [{ tag_name: 'v5.3.30', draft: false, prerelease: false, assets: [] }],
      [archive]: BODY,
    });
    const sent = new Map<string, unknown>();
    const releases = new UpstreamReleases((url, init) => {
      sent.set(url, init?.headers);
      return answer(url);
    }, 'a-token');

    await releases.release('rutorrent', '5.3.30');

    expect(sent).toEqual(new Map<string, unknown>([[api, { authorization: 'Bearer a-token' }], [archive, undefined]]));
  });
});

