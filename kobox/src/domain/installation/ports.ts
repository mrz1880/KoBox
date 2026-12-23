import type { RenderedFile } from '../shared/files.js';
import type { ComponentName } from './ComponentName.js';
import type { InstallState } from './InstallState.js';
import type { Version } from './Version.js';

// Read-only facts about the host, gathered BEFORE any mutation. hasTunDevice
// is not a preflight gate — the openvpn installer uses it to decide whether
// tunnels can actually start (containers usually lack /dev/net/tun).
export interface SystemFacts {
  readonly osId: string;
  readonly osVersionId: string;
  readonly arch: string;
  readonly euid: number;
  readonly rootFsType: string;
  readonly hasDefaultRoute: boolean;
  readonly hasTunDevice: boolean;
}

export interface SystemFactsPort {
  gather(): Promise<SystemFacts>;
}

// Unit lifecycle for installers. Distinct from the per-user ServiceControlPort
// (user domain): here units are named directly and enable/disable matters.
export interface SystemdPort {
  daemonReload(): Promise<void>;
  enable(unit: string, opts?: { readonly now?: boolean }): Promise<void>;
  disable(unit: string, opts?: { readonly now?: boolean }): Promise<void>;
  start(unit: string): Promise<void>;
  stop(unit: string): Promise<void>;
  reloadOrRestart(unit: string): Promise<void>;
  isActive(unit: string): Promise<boolean>;
}

export type ConfigCheckResult = { readonly ok: true } | { readonly ok: false; readonly detail: string };

// The anti-brick validators: a rendered config is only kept when the
// service's own checker accepts it (sshd -t, nginx -t, named-checkconf).
export interface ConfigCheckPort {
  sshd(): Promise<ConfigCheckResult>;
  nginx(): Promise<ConfigCheckResult>;
  bind(): Promise<ConfigCheckResult>;
  samba(): Promise<ConfigCheckResult>;
}

// Small host mutations installers need beyond packages/files/units. The one
// anti-corruption seam to Debian for installation; every op stays argv-only
// or plain fs in the adapter.
// How a release tarball is shaped inside. Not a boolean: "strip one component"
// describes the tar flag, this describes the archive — and getting it wrong
// silently produces an empty directory rather than an error.
export type ArchiveLayout =
  // ruTorrent: everything under one top-level directory named after the tag
  | 'inside-one-directory'
  // librespeed: the binary and its LICENSE sit at the root of the archive
  | 'files-at-the-top';

export interface InstallHostPort {
  hostname(): Promise<string>;
  pathExists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string | undefined>;
  removeFile(path: string): Promise<void>;
  // a directory and everything in it; one that is not there is not an error
  removeDir(path: string): Promise<void>;
  ensureDir(path: string, mode: string): Promise<void>;
  chown(path: string, owner: string, group: string): Promise<void>;
  // creates the file only when absent; returns true when it was created
  ensureFile(file: RenderedFile): Promise<boolean>;
  // creates the symlink only when absent; returns true when it was created
  ensureSymlink(linkPath: string, target: string): Promise<boolean>;
  // Installs a release as a fresh tree, never over the running one: what the
  // new release dropped must not survive it. Any tar the host can read (gzip,
  // bzip2, xz): the vendored releases do not agree on a compression. The
  // paths in `keep` (relative to `dir`) are carried over from the running
  // tree; the running tree is left beside it as `<dir>.previous`, replacing
  // an older one.
  replaceTree(
    dir: string,
    archive: string,
    layout: ArchiveLayout,
    keep: readonly string[],
  ): Promise<void>;
  // owner and mode kept; an existing destination is replaced
  copyFile(source: string, destination: string): Promise<void>;
  // undoes replaceTree: `<dir>.previous` serves again, the new tree is gone
  restorePreviousTree(dir: string): Promise<void>;
  applySysctl(): Promise<void>;
  postconf(settings: Readonly<Record<string, string>>): Promise<void>;
  postmap(path: string): Promise<void>;
  preseedDebconf(selections: readonly string[]): Promise<void>;
  mountOptions(mountPoint: string): Promise<readonly string[]>;
  activateQuota(mountPoint: string): Promise<void>;
  // creates an idempotent nologin system account (group + user) — the portal
  // runs under it (Phase 6)
  ensureServiceAccount(name: string): Promise<void>;
  // a plain group, idempotent: one that exists is left as it is
  ensureGroup(name: string): Promise<void>;
  // owner:group + mode on an existing path (the shared DB dir/file)
  setOwnership(path: string, owner: string, group: string, mode: string): Promise<void>;
}

// apt behind a port: installers declare desired packages, the adapter keeps
// the calls argv-only and skips work already done (fast idempotent re-runs).
export interface PackagePort {
  refresh(): Promise<void>;
  ensureInstalled(packages: readonly string[]): Promise<void>;
  isAvailable(pkg: string): Promise<boolean>;
  isInstalled(pkg: string): Promise<boolean>;
  installedVersion(pkg: string): Promise<string | undefined>;
}

// §5.6 verified downloads: bytes reach destPath only after the sha256
// matches; anything else throws and leaves no partial file behind.
export interface ArtifactFetchPort {
  fetchVerified(url: string, sha256: string, destPath: string): Promise<void>;
}

export interface ComponentRecord {
  readonly name: ComponentName;
  readonly state: InstallState;
  readonly version?: Version;
  readonly reason?: string;
  readonly installedAt?: string;
}

// The durable install registry: every attempt leaves a truthful row, which is
// what makes re-runs resumable (planInstallation reads states()).
export interface ComponentRegistry {
  states(): Promise<ReadonlyMap<string, InstallState>>;
  list(): Promise<readonly ComponentRecord[]>;
  get(name: ComponentName): Promise<ComponentRecord | undefined>;
  markInstalled(name: ComponentName, version: Version | undefined, now: string): Promise<void>;
  markFailed(name: ComponentName, reason: string, now: string): Promise<void>;
  markSkipped(name: ComponentName, reason: string, now: string): Promise<void>;
  reset(name: ComponentName, now: string): Promise<void>;
}

// The public name this box answers on, and the address certificate notices go
// to. Persisted rather than read from the environment so an operator can set it
// without editing a unit file, while KOBOX_LE_DOMAIN keeps working for anyone
// who already scripted it.
export interface SiteSettings {
  readonly domain: string;
  readonly email: string;
}

export interface SiteSettingsRepository {
  get(): Promise<SiteSettings | undefined>;
  save(settings: SiteSettings): Promise<void>;
}
