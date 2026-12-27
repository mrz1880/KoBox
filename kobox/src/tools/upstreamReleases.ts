import { createHash } from 'node:crypto';
import { versionOf, type PinnedComponent } from './pinWatch.js';

export type UpstreamFetch = (url: string, init?: { headers: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  text(): Promise<string>;
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

interface GitHubRelease {
  readonly tag_name: string;
  readonly draft: boolean;
  readonly prerelease: boolean;
  readonly assets: readonly {
    readonly name: string;
    readonly browser_download_url: string;
    readonly digest: string | null;
  }[];
}

const GITHUB = 'https://github.com/';
const GITHUB_API = 'https://api.github.com/';

// Where each component is published, and which file of a release KoBox installs.
const ON_GITHUB: Readonly<Record<Exclude<PinnedComponent, 'nextcloud'>, { project: string; asset?: RegExp }>> = {
  // no asset: the tag's source archive
  rutorrent: { project: `${GITHUB}Novik/ruTorrent` },
  nanomon: { project: 'https://github.com/mrz1880/nanomon', asset: /^nanomon-x86_64-unknown-linux-musl$/ },
  speedtest: { project: `${GITHUB}librespeed/speedtest-cli`, asset: /_linux_amd64\.tar\.gz$/ },
  nextcloudSso: { project: `${GITHUB}nextcloud-releases/user_saml`, asset: /^user_saml-v[\d.]+\.tar\.gz$/ },
  // only its versions are read: KoBox builds the binary it pins
  rtorrent: { project: `${GITHUB}rakshasa/rtorrent` },
};

// 'owner/name' of a project's url
function repoOf(component: Exclude<PinnedComponent, 'nextcloud'>): string {
  return ON_GITHUB[component].project.slice(GITHUB.length);
}

const NEXTCLOUD_RELEASES = 'https://download.nextcloud.com/server/releases/';
const NEXTCLOUD_TARBALL = /nextcloud-(\d+\.\d+\.\d+)\.tar\.bz2"/g;

export class UpstreamReleases {
  // githubToken: without one GitHub allows an address 60 calls an hour, which
  // the machines of GitHub Actions share and use up
  constructor(
    private readonly fetchFn: UpstreamFetch,
    private readonly githubToken?: string,
  ) {}

  // upstream's published release versions, as upstream spells them
  async versions(component: PinnedComponent): Promise<string[]> {
    if (component === 'nextcloud') {
      const listing = await this.text(NEXTCLOUD_RELEASES);
      return [...new Set([...listing.matchAll(NEXTCLOUD_TARBALL)].map((match) => match[1] ?? ''))];
    }
    return (await this.githubReleases(component)).map((release) => release.tag_name);
  }

  // the url KoBox would pin for that version, and the sha256 of what it serves,
  // checked against the sum upstream publishes when it publishes one
  async release(component: PinnedComponent, version: string): Promise<{ url: string; sha256: string }> {
    if (component === 'nextcloud') {
      const url = `${NEXTCLOUD_RELEASES}nextcloud-${version}.tar.bz2`;
      const published = (await this.text(`${url}.sha256`)).trim().split(/\s+/)[0];
      return { url, sha256: await this.verified(url, published) };
    }
    const { project, asset } = ON_GITHUB[component];
    const repo = repoOf(component);
    const release = (await this.githubReleases(component)).find((candidate) => versionOf(candidate.tag_name) === versionOf(version));
    if (release === undefined) {
      throw new Error(`${repo} has no release ${version}`);
    }
    if (asset === undefined) {
      const url = `${project}/archive/refs/tags/${release.tag_name}.tar.gz`;
      return { url, sha256: await this.verified(url, undefined) };
    }
    const file = release.assets.find((candidate) => asset.test(candidate.name));
    if (file === undefined) {
      throw new Error(`${repo} ${release.tag_name} publishes no file matching ${String(asset)}`);
    }
    const published = file.digest?.startsWith('sha256:') === true ? file.digest.slice('sha256:'.length) : undefined;
    return { url: file.browser_download_url, sha256: await this.verified(file.browser_download_url, published) };
  }

  private async githubReleases(component: Exclude<PinnedComponent, 'nextcloud'>): Promise<GitHubRelease[]> {
    const response = await this.get(`${GITHUB_API}repos/${repoOf(component)}/releases?per_page=20`);
    const releases = (await response.json()) as GitHubRelease[];
    return releases.filter((release) => !release.draft && !release.prerelease);
  }

  private async verified(url: string, published: string | undefined): Promise<string> {
    const body = await (await this.get(url)).arrayBuffer();
    const sha256 = createHash('sha256').update(Buffer.from(body)).digest('hex');
    if (published !== undefined && published !== sha256) {
      throw new Error(`${url} does not match its published sha256 (${published}, got ${sha256})`);
    }
    return sha256;
  }

  private async text(url: string): Promise<string> {
    return (await this.get(url)).text();
  }

  private async get(url: string): ReturnType<UpstreamFetch> {
    // the token goes to GitHub's API only, never to a host serving a download
    const response =
      this.githubToken !== undefined && url.startsWith(GITHUB_API)
        ? await this.fetchFn(url, { headers: { authorization: `Bearer ${this.githubToken}` } })
        : await this.fetchFn(url);
    if (!response.ok) {
      throw new Error(`${url} answered ${String(response.status)}`);
    }
    return response;
  }
}
